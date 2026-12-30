import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  cleanupTempDir,
  makeTempDir,
  runNodeCli,
} from '../ci/test-helpers.mjs';
import {
  loadReleasePin,
  resolvePlatform,
  runWrapper,
  validateReleasePin,
  main as wrapperMain,
} from './local.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const pin = loadReleasePin(workspaceRoot);

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

function writeExecutable(path, content) {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

function fakeBinaryScript(version, options = {}) {
  return `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') {
  console.log(${JSON.stringify(`sonar-local ${version}`)});
  process.exit(0);
}
process.stdout.write(${JSON.stringify(options.stdout ?? '{"status":"passed"}\n')});
process.stderr.write(${JSON.stringify(options.stderr ?? 'diagnostic\n')});
process.exit(${options.exitCode ?? 0});
`;
}

test('release pin verifies exact published ci-reporting v0.7.0 assets and canonical schema', () => {
  assert.equal(pin.version, 'v0.7.0');
  assert.equal(pin.repository, 'peterjokumsen/ci-reporting');
  assert.equal(pin.commit, 'c2014d80f5bc549ba07cd660356cb2de6ef3c029');
  assert.equal(
    pin.baseUrl,
    'https://github.com/peterjokumsen/ci-reporting/releases/download/v0.7.0',
  );
  assert.deepEqual(Object.keys(pin.assets).sort(), [
    'darwin-amd64',
    'darwin-arm64',
    'linux-amd64',
    'linux-arm64',
    'windows-amd64',
  ]);
  assert.equal(
    pin.assets['linux-amd64'].archiveSha256,
    '23124c57f95a35481383629581b7bc206b70e9727e1ec24151bfa2bd515c1fe8',
  );
  assert.equal(
    pin.assets['linux-amd64'].binarySha256,
    'f79ae335b2e6da643b601d1f9e35c61866408b8224d672d3d52a723168ee205a',
  );
  const schema = readFileSync(join(workspaceRoot, pin.contractSchema.path));
  assert.equal(sha256(schema), pin.contractSchema.sha256);
  assert.equal(
    pin.contractSchema.sha256,
    '6eb3077a184098e0c6155ca8b6e12188e979164142269e1774a08dfa373d5294',
  );
});

test('release pin validation rejects floating refs, wrong assets and weak hashes', () => {
  const cases = [
    [
      (copy) => {
        copy.baseUrl =
          'https://github.com/peterjokumsen/ci-reporting/releases/latest/download';
      },
      /exact release tag/,
    ],
    [
      (copy) => {
        copy.version = 'v0.7.1';
        copy.baseUrl =
          'https://github.com/peterjokumsen/ci-reporting/releases/download/v0.7.1';
      },
      /exact release asset/,
    ],
    [
      (copy) => {
        copy.assets['linux-amd64'].binarySha256 = 'abc';
      },
      /lowercase SHA-256/,
    ],
    [
      (copy) => {
        copy.assets['linux-amd64'].archive =
          'sonar-local-v0.7.0-linux-amd64.zip';
      },
      /exact release asset/,
    ],
    [
      (copy) => {
        copy.unexpected = true;
      },
      /unexpected field/,
    ],
  ];
  for (const [mutate, pattern] of cases) {
    const copy = structuredClone(pin);
    mutate(copy);
    assert.throws(() => validateReleasePin(copy), pattern);
  }
  assert.equal(resolvePlatform('linux', 'x64'), 'linux-amd64');
  assert.throws(
    () => resolvePlatform('freebsd', 'x64'),
    /unsupported platform/,
  );
});

test('wrapper rejects wrong versions, tampered cache and missing binaries', () => {
  const root = makeTempDir('sonar-wrapper-invalid-');
  try {
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(
      join(root, 'config/sonar-local-release.json'),
      readFileSync(join(workspaceRoot, 'config/sonar-local-release.json')),
    );
    const binDir = join(root, 'bin');
    mkdirSync(binDir);
    const wrongVersion = join(binDir, 'sonar-local');
    writeExecutable(wrongVersion, fakeBinaryScript('v0.6.0'));
    assert.throws(
      () =>
        runWrapper([], {
          workspaceRoot: root,
          platform: 'linux-amd64',
          env: { PATH: process.env.PATH, SONAR_LOCAL_BIN: wrongVersion },
        }),
      /version mismatch/,
    );
    const cacheDir = join(root, '.cache/sonar-local/v0.7.0/linux-amd64');
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, 'sonar-local'), 'tampered');
    assert.throws(
      () =>
        runWrapper([], {
          workspaceRoot: root,
          platform: 'linux-amd64',
          env: { PATH: process.env.PATH },
        }),
      /checksum mismatch/,
    );
    const stderr = {
      data: '',
      write(chunk) {
        this.data += chunk;
      },
    };
    assert.equal(
      wrapperMain([], {
        workspaceRoot: root,
        env: { PATH: process.env.PATH },
        stderr,
      }),
      2,
    );
    assert.match(stderr.data, /sonar-local wrapper:/);
  } finally {
    cleanupTempDir(root);
  }
});

test('wrapper forwards arguments, stdout, stderr and exit code unchanged', () => {
  const root = makeTempDir('sonar-wrapper-forward-');
  try {
    const fake = join(root, 'sonar-local');
    const expectedStdout = '{"status":"findings","exitCode":5}\n';
    const expectedStderr = 'diagnostic line\n';
    writeExecutable(
      fake,
      fakeBinaryScript(pin.version, {
        stdout: expectedStdout,
        stderr: expectedStderr,
        exitCode: 5,
      }),
    );
    const result = runNodeCli(
      join(workspaceRoot, 'scripts/sonar/local.mjs'),
      ['--result', 'dist/sonar-local/result.json', '--submit'],
      { SONAR_LOCAL_BIN: fake },
    );
    assert.equal(result.status, 5);
    assert.equal(result.stdout, expectedStdout);
    assert.equal(result.stderr, expectedStderr);
  } finally {
    cleanupTempDir(root);
  }
});

test('wrapper reports missing pinned binary without starting a scan', () => {
  const root = makeTempDir('sonar-wrapper-missing-');
  try {
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(
      join(root, 'config/sonar-local-release.json'),
      readFileSync(join(workspaceRoot, 'config/sonar-local-release.json')),
    );
    const stderr = {
      data: '',
      write(chunk) {
        this.data += chunk;
      },
    };
    assert.equal(
      wrapperMain(['--repo-root', root], {
        workspaceRoot: root,
        env: { PATH: process.env.PATH },
        stderr,
      }),
      2,
    );
    assert.match(stderr.data, /run pnpm sonar:local:install/);
  } finally {
    cleanupTempDir(root);
  }
});
