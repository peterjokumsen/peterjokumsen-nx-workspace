import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  FAMILY_QUEST_MAX_BYTES,
  prepareFamilyQuestSwaArtifact,
} from './family-quest-swa-artifact.mjs';

const scriptPath = fileURLToPath(
  new URL('./family-quest-swa-artifact.mjs', import.meta.url),
);
const validConfig = {
  navigationFallback: {
    rewrite: '/index.html',
    exclude: ['/api/*'],
  },
  platform: {
    apiRuntime: 'node:22',
  },
};

function createApp(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fq-swa-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appRoot = join(root, 'app');
  const browserRoot = join(appRoot, 'browser');
  mkdirSync(browserRoot, { recursive: true });
  writeFileSync(
    join(browserRoot, 'index.html'),
    '<!doctype html><html></html>',
  );
  if (options.skipConfig !== true) {
    writeFileSync(
      join(browserRoot, 'staticwebapp.config.json'),
      options.configContent ?? JSON.stringify(validConfig, null, 2),
    );
  }
  if (options.skipIndex !== true) {
    writeFileSync(
      join(browserRoot, 'index.html'),
      '<!doctype html><html></html>',
    );
  } else {
    rmSync(join(browserRoot, 'index.html'), { force: true });
  }
  if (options.assets !== false) {
    mkdirSync(join(browserRoot, 'assets'), { recursive: true });
    writeFileSync(join(browserRoot, 'assets', 'icon.svg'), '<svg></svg>');
  }
  for (const [file, content] of Object.entries(options.staticFiles ?? {})) {
    const target = join(browserRoot, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  if (options.api !== false) {
    const apiRoot = join(appRoot, 'api');
    mkdirSync(apiRoot, { recursive: true });
    writeFileSync(join(apiRoot, 'index.js'), 'export default {};');
    writeFileSync(
      join(apiRoot, 'package.json'),
      JSON.stringify({ name: 'synthetic-api' }),
    );
  }
  for (const [file, content] of Object.entries(options.apiFiles ?? {})) {
    const target = join(appRoot, 'api', file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  if (options.apiFileInsteadOfDirectory) {
    rmSync(join(appRoot, 'api'), { recursive: true, force: true });
    writeFileSync(join(appRoot, 'api'), 'not a directory');
  }
  return { root, appRoot, outputDir: join(root, 'swa') };
}

test('preview packaging copies only synthetic static output and excludes API artifacts', (t) => {
  const { appRoot, outputDir } = createApp(t);
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, 'stale.txt'), 'stale');

  const summary = prepareFamilyQuestSwaArtifact({
    appRoot,
    outputDir,
    target: 'preview',
  });

  assert.equal(summary.target, 'preview');
  assert.equal(summary.apiIncluded, false);
  assert.equal(summary.apiFiles, 0);
  assert.equal(summary.apiBytes, 0);
  assert.equal(summary.staticFiles, 3);
  assert.ok(summary.staticBytes > 0);
  assert.equal(summary.totalBytes, summary.staticBytes);
  assert.equal(existsSync(join(outputDir, 'api')), false);
  assert.equal(existsSync(join(outputDir, 'stale.txt')), false);
  assert.equal(
    readFileSync(join(outputDir, 'index.html'), 'utf8'),
    '<!doctype html><html></html>',
  );
  assert.deepEqual(
    JSON.parse(
      readFileSync(join(outputDir, 'staticwebapp.config.json'), 'utf8'),
    ),
    validConfig,
  );
  assert.equal(existsSync(join(outputDir, 'assets', 'icon.svg')), true);
});

test('preview packaging ignores API source even when API contains secret-like files', (t) => {
  const { appRoot, outputDir } = createApp(t, {
    apiFiles: { 'local.settings.json': '{}' },
  });
  const summary = prepareFamilyQuestSwaArtifact({
    appRoot,
    outputDir,
    target: 'preview',
  });
  assert.equal(summary.apiIncluded, false);
  assert.equal(existsSync(join(outputDir, 'api')), false);
});

test('production packaging includes optional API artifact and measures sizes', (t) => {
  const { appRoot, outputDir } = createApp(t);
  const summary = prepareFamilyQuestSwaArtifact({
    appRoot,
    outputDir,
    target: 'production',
  });

  assert.equal(summary.target, 'production');
  assert.equal(summary.apiIncluded, true);
  assert.equal(summary.apiFiles, 2);
  assert.ok(summary.apiBytes > 0);
  assert.equal(summary.totalBytes, summary.staticBytes + summary.apiBytes);
  assert.equal(
    readFileSync(join(outputDir, 'api', 'index.js'), 'utf8'),
    'export default {};',
  );
  assert.equal(existsSync(join(outputDir, 'api', 'package.json')), true);
});

test('production packaging works without an API artifact', (t) => {
  const { appRoot, outputDir } = createApp(t, { api: false });
  const summary = prepareFamilyQuestSwaArtifact({
    appRoot,
    outputDir,
    target: 'production',
  });
  assert.equal(summary.apiIncluded, false);
  assert.equal(summary.apiBytes, 0);
  assert.equal(existsSync(join(outputDir, 'api')), false);
});

test('rejects invalid target, paths, config and missing index', (t) => {
  const { appRoot, outputDir } = createApp(t);
  assert.throws(
    () =>
      prepareFamilyQuestSwaArtifact({
        appRoot,
        outputDir,
        target: 'other',
      }),
    /unsupported family quest swa target/i,
  );
  assert.throws(
    () => prepareFamilyQuestSwaArtifact({ appRoot, target: 'preview' }),
    /output directory is required/i,
  );
  assert.throws(
    () =>
      prepareFamilyQuestSwaArtifact({
        appRoot: join(appRoot, 'missing'),
        outputDir,
      }),
    /browser build directory is missing/i,
  );

  const missingIndex = createApp(t, { skipIndex: true });
  assert.throws(
    () =>
      prepareFamilyQuestSwaArtifact({
        appRoot: missingIndex.appRoot,
        outputDir: missingIndex.outputDir,
      }),
    /missing index\.html/i,
  );

  const missingConfig = createApp(t, { skipConfig: true });
  assert.throws(
    () =>
      prepareFamilyQuestSwaArtifact({
        appRoot: missingConfig.appRoot,
        outputDir: missingConfig.outputDir,
      }),
    /missing staticwebapp\.config\.json/i,
  );

  const invalidJson = createApp(t, { configContent: '{not json' });
  assert.throws(
    () =>
      prepareFamilyQuestSwaArtifact({
        appRoot: invalidJson.appRoot,
        outputDir: invalidJson.outputDir,
      }),
    /valid JSON/i,
  );

  const tooLargeConfig = createApp(t, {
    configContent: JSON.stringify({ padding: 'x'.repeat(21 * 1024) }),
  });
  assert.throws(
    () =>
      prepareFamilyQuestSwaArtifact({
        appRoot: tooLargeConfig.appRoot,
        outputDir: tooLargeConfig.outputDir,
      }),
    /exceeds 20480 bytes/i,
  );

  for (const [name, config, pattern] of [
    [
      'wrong fallback',
      {
        ...validConfig,
        navigationFallback: {
          ...validConfig.navigationFallback,
          rewrite: '/home.html',
        },
      },
      /spa fallback/i,
    ],
    [
      'missing api exclude',
      {
        ...validConfig,
        navigationFallback: { rewrite: '/index.html', exclude: [] },
      },
      /exclude \/api\/\*/i,
    ],
    [
      'wrong runtime',
      { ...validConfig, platform: { apiRuntime: 'node:20' } },
      /node:22/i,
    ],
  ]) {
    const app = createApp(t, { configContent: JSON.stringify(config) });
    assert.throws(
      () =>
        prepareFamilyQuestSwaArtifact({
          appRoot: app.appRoot,
          outputDir: app.outputDir,
        }),
      pattern,
      name,
    );
  }
});

test('rejects credential-like files and API paths inside static output', (t) => {
  for (const file of [
    '.env',
    '.env.production',
    'local.settings.json',
    'appsettings.json',
    'credentials.json',
    'service-account.json',
    'cert.pem',
    'cert.key',
    'cert.p12',
    'cert.pfx',
    'api/index.js',
  ]) {
    const { appRoot, outputDir } = createApp(t, {
      staticFiles: { [file]: 'sensitive' },
    });
    assert.throws(
      () => prepareFamilyQuestSwaArtifact({ appRoot, outputDir }),
      /forbidden|api artifact/i,
      file,
    );
  }
});

test('rejects credential-like files and non-directory paths in production API artifact', (t) => {
  const secretApi = createApp(t, {
    apiFiles: { 'local.settings.json': '{}' },
  });
  assert.throws(
    () =>
      prepareFamilyQuestSwaArtifact({
        appRoot: secretApi.appRoot,
        outputDir: secretApi.outputDir,
        target: 'production',
      }),
    /forbidden or credential-like/i,
  );

  const invalidApiDir = createApp(t, { apiFileInsteadOfDirectory: true });
  assert.throws(
    () =>
      prepareFamilyQuestSwaArtifact({
        appRoot: invalidApiDir.appRoot,
        outputDir: invalidApiDir.outputDir,
        target: 'production',
      }),
    /api artifact path must be a directory/i,
  );
});

test('rejects oversized artifacts and file limits before copying', (t) => {
  const { appRoot, outputDir } = createApp(t);
  assert.throws(
    () =>
      prepareFamilyQuestSwaArtifact({
        appRoot,
        outputDir,
        maxFiles: 1,
      }),
    /limit is 1/i,
  );
  assert.throws(
    () =>
      prepareFamilyQuestSwaArtifact({
        appRoot,
        outputDir,
        maxBytes: 1,
      }),
    /exceeds limit 1 bytes/i,
  );
  assert.equal(existsSync(outputDir), false);
  assert.equal(FAMILY_QUEST_MAX_BYTES, 250 * 1024 * 1024);
});

test('rejects symlinks in artifact output', (t) => {
  const { root, appRoot, outputDir } = createApp(t);
  symlinkSync(join(root, 'target.txt'), join(appRoot, 'browser', 'link.txt'));
  assert.throws(
    () => prepareFamilyQuestSwaArtifact({ appRoot, outputDir }),
    /symlink/i,
  );
});

test('CLI packages preview artifact and reports invalid arguments', (t) => {
  const { appRoot, outputDir } = createApp(t);
  const result = spawnSync(
    process.execPath,
    [
      scriptPath,
      '--app-root',
      appRoot,
      '--output',
      outputDir,
      '--target',
      'preview',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.apiIncluded, false);
  assert.equal(existsSync(join(outputDir, 'index.html')), true);

  const invalid = spawnSync(process.execPath, [scriptPath, '--target'], {
    encoding: 'utf8',
  });
  assert.equal(invalid.status, 1);
});

test('CLI reports credential-free build provenance metadata', (t) => {
  const { appRoot, outputDir } = createApp(t);
  const sha = 'a'.repeat(40);
  const result = spawnSync(
    process.execPath,
    [
      scriptPath,
      '--app-root',
      appRoot,
      '--output',
      outputDir,
      '--target',
      'preview',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_SHA: sha, GITHUB_RUN_ID: '12345' },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.deepEqual(summary.provenance, {
    target: 'preview',
    gitSha: sha,
    runId: '12345',
    apiIncluded: false,
    staticFiles: 3,
  });
  assert.doesNotMatch(
    JSON.stringify(summary.provenance),
    /secret|token|credential|private/i,
  );
});
