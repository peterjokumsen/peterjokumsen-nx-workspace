#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PIN_PATH = 'config/sonar-local-release.json';
export const CACHE_ROOT = '.cache/sonar-local';
export const WRAPPER_UNAVAILABLE_EXIT = 2;

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const SHA_PATTERN = /^[a-f0-9]{40}$/;
const VERSION_PATTERN = /^v\d+\.\d+\.\d+$/;
const PLATFORM_ASSETS = {
  'linux-x64': 'linux-amd64',
  'linux-arm64': 'linux-arm64',
  'darwin-x64': 'darwin-amd64',
  'darwin-arm64': 'darwin-arm64',
  'win32-x64': 'windows-amd64',
};

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function assertExactKeys(value, allowed, label) {
  assert(
    value !== null && typeof value === 'object' && !Array.isArray(value),
    `${label} must be an object`,
  );
  for (const key of Object.keys(value)) {
    assert(allowed.includes(key), `${label} has unexpected field ${key}`);
  }
}

export function validateReleasePin(pin) {
  assertExactKeys(
    pin,
    [
      'schemaVersion',
      'version',
      'repository',
      'commit',
      'baseUrl',
      'contractSchema',
      'assets',
    ],
    'release pin',
  );
  assert(pin.schemaVersion === 1, 'release pin schemaVersion must be 1');
  assert(
    VERSION_PATTERN.test(pin.version ?? ''),
    'release pin version must be an exact semantic version tag',
  );
  assert(
    pin.repository === 'peterjokumsen/ci-reporting',
    'release pin repository must be peterjokumsen/ci-reporting',
  );
  assert(
    SHA_PATTERN.test(pin.commit ?? ''),
    'release pin commit must be a 40-character SHA',
  );
  assert(
    pin.baseUrl ===
      `https://github.com/${pin.repository}/releases/download/${pin.version}`,
    'release pin baseUrl must use the exact release tag without floating refs',
  );
  const contract = pin.contractSchema;
  assertExactKeys(
    contract,
    ['path', 'sourcePath', 'sha256'],
    'release pin contractSchema',
  );
  assert(
    contract.path === 'schemas/sonar-local/v1/result.schema.json',
    'release pin contractSchema.path must be the vendored canonical schema',
  );
  assert(
    contract.sourcePath === 'contracts/sonar-local/v1/result.schema.json',
    'release pin contractSchema.sourcePath must be the tagged canonical schema',
  );
  assert(
    SHA256_PATTERN.test(contract.sha256 ?? ''),
    'release pin contractSchema.sha256 must be a lowercase SHA-256',
  );
  assertExactKeys(
    pin.assets,
    [
      'linux-amd64',
      'linux-arm64',
      'darwin-amd64',
      'darwin-arm64',
      'windows-amd64',
    ],
    'release pin assets',
  );
  for (const [platform, expectedBinary] of Object.entries({
    'linux-amd64': 'sonar-local',
    'linux-arm64': 'sonar-local',
    'darwin-amd64': 'sonar-local',
    'darwin-arm64': 'sonar-local',
    'windows-amd64': 'sonar-local.exe',
  })) {
    const asset = pin.assets[platform];
    assertExactKeys(
      asset,
      ['archive', 'archiveSha256', 'binary', 'binarySha256'],
      `release pin assets.${platform}`,
    );
    assert(
      asset.archive === `sonar-local-${pin.version}-${platform}.tar.gz`,
      `release pin assets.${platform}.archive must name the exact release asset`,
    );
    assert(
      asset.binary === expectedBinary,
      `release pin assets.${platform}.binary must be ${expectedBinary}`,
    );
    assert(
      SHA256_PATTERN.test(asset.archiveSha256 ?? ''),
      `release pin assets.${platform}.archiveSha256 must be a lowercase SHA-256`,
    );
    assert(
      SHA256_PATTERN.test(asset.binarySha256 ?? ''),
      `release pin assets.${platform}.binarySha256 must be a lowercase SHA-256`,
    );
  }
  return pin;
}

export function loadReleasePin(workspaceRoot = repositoryRoot) {
  const pinPath = join(resolve(workspaceRoot), PIN_PATH);
  let pin;
  try {
    pin = JSON.parse(readFileSync(pinPath, 'utf8'));
  } catch (error) {
    throw new Error(`unable to read ${PIN_PATH}: ${error.message}`);
  }
  return validateReleasePin(pin);
}

export function resolvePlatform(
  platform = process.platform,
  arch = process.arch,
) {
  const assetKey = PLATFORM_ASSETS[`${platform}-${arch}`];
  if (!assetKey) {
    throw new Error(
      `unsupported platform ${platform}/${arch}; supported platforms are ${Object.values(PLATFORM_ASSETS).join(', ')}`,
    );
  }
  return assetKey;
}

export function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function sanitizedEnvironment(env) {
  const allowed = [
    'PATH',
    'HOME',
    'TMPDIR',
    'TEMP',
    'TMP',
    'SystemRoot',
    'WINDIR',
  ];
  const minimal = {};
  for (const key of allowed) {
    if (typeof env[key] === 'string' && env[key].length > 0) {
      minimal[key] = env[key];
    }
  }
  return minimal;
}

export function verifyBinaryVersion(
  binaryPath,
  pin,
  { env = process.env, spawnImpl = spawnSync, cwd = repositoryRoot } = {},
) {
  const result = spawnImpl(binaryPath, ['--version'], {
    cwd,
    encoding: 'utf8',
    env: sanitizedEnvironment(env),
    timeout: 15000,
  });
  if (result.error) {
    throw new Error(
      `unable to execute ${binaryPath} --version: ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `${binaryPath} --version exited with status ${result.status ?? 'unknown'}`,
    );
  }
  const actual = String(result.stdout ?? '').trim();
  const expected = `sonar-local ${pin.version}`;
  if (actual !== expected) {
    throw new Error(
      `${binaryPath} version mismatch: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`,
    );
  }
}

function verifyRegularFile(path, label) {
  let info;
  try {
    info = lstatSync(path);
  } catch {
    throw new Error(`${label} is unavailable at ${path}`);
  }
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error(`${label} must be a regular non-symlink file: ${path}`);
  }
}

export function resolveLocalBinary(
  pin,
  {
    workspaceRoot = repositoryRoot,
    env = process.env,
    platform = resolvePlatform(),
    spawnImpl = spawnSync,
  } = {},
) {
  const asset = pin.assets[platform];
  if (!asset) {
    throw new Error(`release pin does not contain an asset for ${platform}`);
  }
  const override = String(env.SONAR_LOCAL_BIN ?? '').trim();
  if (override) {
    const binaryPath = resolve(override);
    verifyRegularFile(binaryPath, 'SONAR_LOCAL_BIN binary');
    verifyBinaryVersion(binaryPath, pin, { env, spawnImpl });
    return binaryPath;
  }
  const cachePath = join(
    resolve(workspaceRoot),
    CACHE_ROOT,
    pin.version,
    platform,
    asset.binary,
  );
  try {
    verifyRegularFile(cachePath, `pinned sonar-local ${pin.version} binary`);
  } catch (error) {
    throw new Error(
      `${error.message}; run pnpm sonar:local:install or set SONAR_LOCAL_BIN to a verified ${pin.version} binary`,
    );
  }
  const digest = sha256File(cachePath);
  if (digest !== asset.binarySha256) {
    throw new Error(
      `cached sonar-local ${pin.version} binary checksum mismatch (expected ${asset.binarySha256}, received ${digest}); reject tampered cache`,
    );
  }
  verifyBinaryVersion(cachePath, pin, { env, spawnImpl });
  return cachePath;
}

export function runWrapper(
  argv,
  {
    workspaceRoot = repositoryRoot,
    env = process.env,
    platform = resolvePlatform(),
    pin = loadReleasePin(workspaceRoot),
    spawnImpl = spawnSync,
  } = {},
) {
  validateReleasePin(pin);
  const binaryPath = resolveLocalBinary(pin, {
    workspaceRoot,
    env,
    platform,
    spawnImpl,
  });
  const result = spawnImpl(binaryPath, argv, {
    cwd: process.cwd(),
    env,
    stdio: 'inherit',
  });
  if (result.error) {
    throw new Error(
      `unable to execute pinned sonar-local: ${result.error.message}`,
    );
  }
  return typeof result.status === 'number' ? result.status : 1;
}

export function main(
  argv = process.argv.slice(2),
  {
    workspaceRoot = repositoryRoot,
    env = process.env,
    stderr = process.stderr,
  } = {},
) {
  try {
    return runWrapper(argv, { workspaceRoot, env });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`sonar-local wrapper: ${message}\n`);
    return WRAPPER_UNAVAILABLE_EXIT;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
