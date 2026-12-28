import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  findStagedSecretIssues,
  stagedContentIssue,
  stagedPathIssue,
} from './check-staged-secrets.mjs';
import {
  runFamilyQuestDev,
  sanitizeChildEnvironment,
} from './family-quest-dev.mjs';
import { writeStagingSetupFiles } from './family-quest-setup-staging.mjs';

const workspaceRoot = fileURLToPath(new URL('..', import.meta.url));

function createCollector() {
  let value = '';
  return {
    write(chunk) {
      value += String(chunk);
    },
    get text() {
      return value;
    },
  };
}

function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error('Timed out waiting for test condition.'));
        return;
      }
      setTimeout(check, 20);
    };
    check();
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(port);
      });
    });
  });
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function createTempDirectory() {
  return mkdtempSync(join(tmpdir(), 'fq-dev-script-'));
}

function writeHttpFixture(directory, name, healthPath) {
  const scriptPath = join(directory, `${name}.mjs`);
  writeFileSync(
    scriptPath,
    `
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
const port = Number(process.argv[2]);
const envFile = process.argv[3];
const healthPath = ${JSON.stringify(healthPath)};
writeFileSync(envFile, JSON.stringify(process.env));
const server = createServer((request, response) => {
  if (request.url === healthPath || request.url === '/') {
    response.statusCode = 200;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  response.statusCode = 404;
  response.end();
});
server.listen(port, '127.0.0.1', () => {
  process.stdout.write(${JSON.stringify(`${name} ready`)}+'\\n');
});
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
`,
  );
  return scriptPath;
}

function assertSanitizedEnvironment(env) {
  for (const forbidden of [
    'GOOGLE_SERVICE_ACCOUNT_JSON',
    'GOOGLE_SERVICE_ACCOUNT_JSON_PATH',
    'FAMILY_QUEST_REPOSITORY',
    'FAMILY_QUEST_LOCAL_IDENTITY_SUBJECT',
    'SOME_API_KEY',
    'GITHUB_TOKEN',
  ]) {
    assert.equal(Object.hasOwn(env, forbidden), false, forbidden);
  }
  assert.equal(env.NORMAL_FLAG, 'visible');
}

test('launcher starts both services, sanitizes child env and shuts both down on signal', async () => {
  const directory = createTempDirectory();
  try {
    const backendPort = await getFreePort();
    const frontendPort = await getFreePort();
    const backendEnv = join(directory, 'backend-env.json');
    const frontendEnv = join(directory, 'frontend-env.json');
    const backend = writeHttpFixture(directory, 'backend', '/healthz');
    const frontend = writeHttpFixture(directory, 'frontend', '/');
    const signalSource = new EventEmitter();
    const stdout = createCollector();
    const stderr = createCollector();
    const children = [];
    const run = runFamilyQuestDev({
      workspaceRoot: directory,
      backendCommand: [
        process.execPath,
        backend,
        String(backendPort),
        backendEnv,
      ],
      frontendCommand: [
        process.execPath,
        frontend,
        String(frontendPort),
        frontendEnv,
      ],
      backendHealthUrl: `http://127.0.0.1:${backendPort}/healthz`,
      frontendUrl: `http://127.0.0.1:${frontendPort}/`,
      signalSource,
      stdout,
      stderr,
      pollIntervalMs: 20,
      readyTimeoutMs: 3000,
      env: {
        ...process.env,
        GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
          private_key: 'synthetic',
        }),
        GOOGLE_SERVICE_ACCOUNT_JSON_PATH: '/tmp/ignored.json',
        FAMILY_QUEST_REPOSITORY: 'google-staging',
        FAMILY_QUEST_LOCAL_IDENTITY_SUBJECT: 'synthetic-robin',
        SOME_API_KEY: 'synthetic-api-key',
        GITHUB_TOKEN: 'synthetic-token',
        NORMAL_FLAG: 'visible',
      },
      spawnImpl: (command, args, options) => {
        const child = spawn(command, args, options);
        children.push(child);
        return child;
      },
    });

    await waitFor(() =>
      stdout.text.includes(
        `Family Quest staging dev ready: http://127.0.0.1:${frontendPort}/`,
      ),
    );
    assert.equal(children.length, 2);
    assert.equal(existsSync(backendEnv), true);
    assert.equal(existsSync(frontendEnv), true);
    assertSanitizedEnvironment(JSON.parse(readFileSync(backendEnv, 'utf8')));
    assertSanitizedEnvironment(JSON.parse(readFileSync(frontendEnv, 'utf8')));

    const pids = children.map((child) => child.pid);
    signalSource.emit('SIGINT');
    const exitCode = await run;
    assert.equal(exitCode, 0);
    for (const pid of pids) {
      assert.equal(isProcessAlive(pid), false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('launcher fails before starting frontend when backend exits without readiness', async () => {
  const directory = createTempDirectory();
  try {
    const stdout = createCollector();
    const stderr = createCollector();
    let spawnCount = 0;
    const code = await runFamilyQuestDev({
      workspaceRoot: directory,
      backendCommand: [
        process.execPath,
        '-e',
        'process.stderr.write("backend failed cleanly with redacted reason\\n"); process.exit(2);',
      ],
      frontendCommand: [process.execPath, '-e', 'process.exit(9);'],
      backendHealthUrl: 'http://127.0.0.1:65530/healthz',
      frontendUrl: 'http://127.0.0.1:65531/',
      signalSource: new EventEmitter(),
      stdout,
      stderr,
      pollIntervalMs: 20,
      readyTimeoutMs: 1000,
      spawnImpl: (...args) => {
        spawnCount += 1;
        return spawn(...args);
      },
    });
    assert.equal(code, 1);
    assert.equal(spawnCount, 1);
    assert.match(stderr.text, /backend failed cleanly with redacted reason/);
    assert.match(stderr.text, /could not start backend/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('launcher stops backend when frontend fails and when startup times out', async () => {
  const directory = createTempDirectory();
  try {
    const backendPort = await getFreePort();
    const backend = writeHttpFixture(directory, 'backend', '/healthz');
    const backendEnv = join(directory, 'backend-env.json');
    const stdout = createCollector();
    const stderr = createCollector();
    const spawned = [];
    const code = await runFamilyQuestDev({
      workspaceRoot: directory,
      backendCommand: [
        process.execPath,
        backend,
        String(backendPort),
        backendEnv,
      ],
      frontendCommand: [
        process.execPath,
        '-e',
        'process.stderr.write("frontend failed safely\\n"); process.exit(3);',
      ],
      backendHealthUrl: `http://127.0.0.1:${backendPort}/healthz`,
      frontendUrl: 'http://127.0.0.1:65532/',
      signalSource: new EventEmitter(),
      stdout,
      stderr,
      pollIntervalMs: 20,
      readyTimeoutMs: 1000,
      spawnImpl: (...args) => {
        const child = spawn(...args);
        spawned.push(child);
        return child;
      },
    });
    assert.equal(code, 1);
    assert.match(stderr.text, /frontend failed safely/);
    assert.match(stderr.text, /could not start frontend/);
    for (const child of spawned) {
      assert.equal(isProcessAlive(child.pid), false);
    }

    const timeoutChildren = [];
    const timeoutCode = await runFamilyQuestDev({
      workspaceRoot: directory,
      backendCommand: [process.execPath, '-e', 'setInterval(() => {}, 1000);'],
      frontendCommand: [process.execPath, '-e', 'process.exit(0);'],
      backendHealthUrl: 'http://127.0.0.1:65533/healthz',
      frontendUrl: 'http://127.0.0.1:65534/',
      signalSource: new EventEmitter(),
      stdout,
      stderr,
      pollIntervalMs: 20,
      readyTimeoutMs: 120,
      spawnImpl: (...args) => {
        const child = spawn(...args);
        timeoutChildren.push(child);
        return child;
      },
    });
    assert.equal(timeoutCode, 1);
    assert.match(stderr.text, /timed out waiting/);
    for (const child of timeoutChildren) {
      assert.equal(isProcessAlive(child.pid), false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('environment sanitizer removes Family Quest and credential variables', () => {
  const sanitized = sanitizeChildEnvironment({
    PATH: '/usr/bin',
    HOME: '/home/person',
    GOOGLE_SERVICE_ACCOUNT_JSON: '{}',
    FAMILY_QUEST_REPOSITORY: 'google-staging',
    SOME_TOKEN: 'secret',
    PRIVATE_KEY: 'secret',
    NORMAL: 'kept',
  });
  assert.deepEqual(sanitized, {
    PATH: '/usr/bin',
    HOME: '/home/person',
    NORMAL: 'kept',
  });
});

test('staged secret guard rejects credential paths and content without echoing values', () => {
  assert.match(stagedPathIssue('.env.local') ?? '', /forbidden/);
  assert.match(
    stagedPathIssue('nested/service-account.json') ?? '',
    /forbidden/,
  );
  assert.equal(stagedPathIssue('.env.local.example'), null);
  assert.equal(
    stagedPathIssue('docs/family-quest/operations-runbook.md'),
    null,
  );

  const privateKeyMarker = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
  assert.match(stagedContentIssue(privateKeyMarker) ?? '', /private key/);
  const privateKeyField = ['"private', '_key": "synthetic"'].join('');
  assert.match(stagedContentIssue(privateKeyField) ?? '', /private_key/);
  const inlineValue = [
    'GOOGLE_SERVICE_ACCOUNT_JSON',
    '=',
    '{"synthetic":true}',
  ].join('');
  assert.match(stagedContentIssue(inlineValue) ?? '', /inline Google/);
  const fakeApiKey = ['AIza', 'A'.repeat(35)].join('');
  assert.match(stagedContentIssue(fakeApiKey) ?? '', /API key/);

  const issues = findStagedSecretIssues([
    { path: '.env.local', content: '' },
    { path: 'src/example.ts', content: privateKeyMarker },
    { path: 'docs/example.md', content: 'safe content' },
  ]);
  assert.equal(issues.length, 2);
  assert.equal(JSON.stringify(issues).includes(privateKeyMarker), false);
});

test('local configuration and credential patterns are git-ignored while examples are tracked', () => {
  const checkIgnored = (path) => {
    const result = spawnSync(
      'git',
      ['check-ignore', '--quiet', '--no-index', '--', path],
      { cwd: workspaceRoot },
    );
    return result.status === 0;
  };
  for (const ignored of [
    '.env.local',
    '.env.local.backup',
    '.env.local.production',
    '.family-quest.local.json',
    'service-account.json',
    'family-quest-service-account-key.json',
    'family_quest_service_account.json',
    'credentials.json',
    'local.settings.json',
    'appsettings.json',
    'key.pem',
    'key.key',
  ]) {
    assert.equal(checkIgnored(ignored), true, ignored);
  }
  assert.equal(checkIgnored('.env.local.example'), false);
  assert.equal(checkIgnored('docs/family-quest/operations-runbook.md'), false);
});

test('setup helper writes restricted gitignored config referencing key path without key material', () => {
  const directory = createTempDirectory();
  try {
    const workspace = join(directory, 'workspace');
    const home = join(directory, 'home');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(home, { recursive: true });
    const keyPath = join(home, 'staging-service-account.json');
    writeFileSync(
      keyPath,
      JSON.stringify({
        type: 'service_account',
        client_email: 'staging@example-staging.iam.gserviceaccount.com',
        project_id: 'staging-project',
        private_key: 'synthetic-key-material',
      }),
    );
    chmodSync(keyPath, 0o600);
    const trustedPolicyPath = join(
      home,
      '.config/family-quest/staging-trust.json',
    );
    const written = writeStagingSetupFiles({
      workspaceRoot: workspace,
      homeDirectory: home,
      serviceAccountKeyPath: keyPath,
      spreadsheetId: 'staging-sheet-id',
      schemaAssetFileId: 'staging-schema-file',
      schemaAssetFolderId: 'staging-schema-folder',
      assetsFolderId: 'staging-assets-folder',
      identitySubject: 'synthetic-robin',
      trustedPolicyPath,
    });
    assert.equal(written.configPath, join(workspace, '.env.local'));
    assert.equal(statSync(written.configPath).mode & 0o777, 0o600);
    assert.equal(statSync(trustedPolicyPath).mode & 0o777, 0o600);
    const config = readFileSync(written.configPath, 'utf8');
    assert.match(config, /GOOGLE_SERVICE_ACCOUNT_JSON_PATH=/);
    assert.match(config, /FAMILY_QUEST_REPOSITORY=google-staging/);
    assert.match(config, /GOOGLE_SERVICE_ACCOUNT_ENV=staging/);
    assert.equal(config.includes('synthetic-key-material'), false);
    const policy = JSON.parse(readFileSync(trustedPolicyPath, 'utf8'));
    assert.deepEqual(policy, {
      environment: 'staging',
      serviceAccountEmail: 'staging@example-staging.iam.gserviceaccount.com',
      projectId: 'staging-project',
      spreadsheetIds: ['staging-sheet-id'],
      schemaAssetFileIds: ['staging-schema-file'],
      schemaAssetFolderIds: ['staging-schema-folder'],
      assetsFolderIds: ['staging-assets-folder'],
    });
    assert.throws(
      () =>
        writeStagingSetupFiles({
          workspaceRoot: workspace,
          homeDirectory: home,
          serviceAccountKeyPath: keyPath,
          spreadsheetId: 'staging-sheet-id',
          schemaAssetFileId: 'staging-schema-file',
          schemaAssetFolderId: 'staging-schema-folder',
          identitySubject: 'synthetic-robin',
          trustedPolicyPath,
        }),
      /already exists/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('client configuration and source contain no credential or backend-only settings', () => {
  const clientRoot = join(workspaceRoot, 'apps/family-quest/src');
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  };
  walk(clientRoot);
  const proxy = readFileSync(
    join(workspaceRoot, 'apps/family-quest/proxy.staging-local.json'),
    'utf8',
  );
  const forbidden = [
    'GOOGLE_SERVICE_ACCOUNT_JSON',
    'GOOGLE_SERVICE_ACCOUNT_JSON_PATH',
    'serviceAccountKeyPath',
    'private_key',
    'client_email',
  ];
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    for (const marker of forbidden) {
      assert.equal(
        content.includes(marker),
        false,
        `${file} must not contain ${marker}`,
      );
    }
  }
  for (const marker of forbidden) {
    assert.equal(proxy.includes(marker), false);
  }
  const proxyConfig = JSON.parse(proxy);
  assert.equal(proxyConfig['/api'].target, 'http://127.0.0.1:3333');
  assert.equal(proxyConfig['/api'].changeOrigin, false);
  const projectConfig = JSON.parse(
    readFileSync(join(workspaceRoot, 'apps/family-quest/project.json'), 'utf8'),
  );
  const stagingLocalServe =
    projectConfig.targets.serve.configurations['staging-local'];
  assert.equal(stagingLocalServe.host, '127.0.0.1');
  assert.equal(stagingLocalServe.port, 4200);
  assert.equal(
    stagingLocalServe.proxyConfig,
    'apps/family-quest/proxy.staging-local.json',
  );
  assert.equal(stagingLocalServe.headers['Cache-Control'], 'no-store');
  const stagingLocalBuild =
    projectConfig.targets.build.configurations['staging-local'];
  assert.deepEqual(stagingLocalBuild.fileReplacements, [
    {
      replace: 'apps/family-quest/src/environments/environment.ts',
      with: 'apps/family-quest/src/environments/environment.staging-local.ts',
    },
  ]);
  assert.equal(
    Object.hasOwn(
      projectConfig.targets.build.configurations.staging,
      'fileReplacements',
    ),
    false,
  );
  const exampleConfig = readFileSync(
    join(workspaceRoot, '.env.local.example'),
    'utf8',
  );
  assert.match(exampleConfig, /GOOGLE_SERVICE_ACCOUNT_JSON_PATH=/);
  assert.doesNotMatch(exampleConfig, /PRIVATE KEY|client_email/);
  const packageJson = JSON.parse(
    readFileSync(join(workspaceRoot, 'package.json'), 'utf8'),
  );
  assert.equal(
    packageJson.scripts['family-quest:dev:staging'],
    'node scripts/family-quest-dev.mjs',
  );
  assert.match(
    packageJson.scripts['family-quest:setup:staging'],
    /family-quest-setup-staging\.mjs/,
  );
  assert.match(
    packageJson.scripts['family-quest:check:staging'],
    /local-staging\.ts --check/,
  );
});
