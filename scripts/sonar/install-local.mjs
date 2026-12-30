#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CACHE_ROOT,
  loadReleasePin,
  resolvePlatform,
  sanitizedEnvironment,
  sha256File,
  validateReleasePin,
  verifyBinaryVersion,
} from './local.mjs';

export const MAX_RELEASE_ASSET_BYTES = 64 * 1024 * 1024;
const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function runChecked(command, args, { env, spawnImpl, cwd }) {
  const result = spawnImpl(command, args, {
    cwd,
    encoding: 'utf8',
    env: sanitizedEnvironment(env),
    maxBuffer: MAX_RELEASE_ASSET_BYTES,
    timeout: 60000,
  });
  if (result.error) {
    throw new Error(`${command} failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} exited with status ${result.status ?? 'unknown'}: ${String(result.stderr ?? '').trim()}`,
    );
  }
  return String(result.stdout ?? '');
}

export function downloadReleaseAsset(url, fetchImpl, expectedBytes) {
  return Promise.resolve(fetchImpl(url)).then(async (response) => {
    assert(response?.ok === true, `download failed for ${url}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    assert(
      buffer.length > 0 && buffer.length <= expectedBytes,
      `downloaded asset size is invalid for ${url}`,
    );
    return buffer;
  });
}

export function validateSidecar(text, asset) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  assert(lines.length === 1, 'checksum sidecar must contain exactly one line');
  const match = /^([a-f0-9]{64}) [ *](.+)$/.exec(lines[0]);
  assert(match, 'checksum sidecar format is invalid');
  assert(
    match[2] === asset.archive,
    `checksum sidecar names ${JSON.stringify(match[2])}, expected ${JSON.stringify(asset.archive)}`,
  );
  assert(
    match[1] === asset.archiveSha256,
    `checksum sidecar digest mismatch for ${asset.archive}`,
  );
  return match[1];
}

export function validateArchiveListing(listing, verboseListing, asset) {
  const entries = String(listing ?? '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);
  assert(
    entries.length === 1 && entries[0] === asset.binary,
    `release archive must contain only ${asset.binary}`,
  );
  const verbose = String(verboseListing ?? '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);
  assert(verbose.length === 1, 'release archive verbose listing is invalid');
  assert(
    /^-[rwx-]{9}/.test(verbose[0]),
    'release archive entry must be a regular file',
  );
  assert(
    verbose[0].endsWith(` ${asset.binary}`),
    'release archive entry name does not match the pinned binary',
  );
}

export async function installReleaseBinary({
  workspaceRoot = repositoryRoot,
  pin = loadReleasePin(workspaceRoot),
  platform = resolvePlatform(),
  env = process.env,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawnSync,
  logger = console,
} = {}) {
  validateReleasePin(pin);
  const asset = pin.assets[platform];
  if (!asset) {
    throw new Error(`release pin does not contain an asset for ${platform}`);
  }
  const cacheDir = join(
    resolve(workspaceRoot),
    CACHE_ROOT,
    pin.version,
    platform,
  );
  const target = join(cacheDir, asset.binary);
  if (existsSync(target)) {
    const info = lstatSync(target);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error(`existing cache target is not a regular file: ${target}`);
    }
    const existingDigest = sha256File(target);
    if (existingDigest !== asset.binarySha256) {
      throw new Error(
        `existing cached binary checksum does not match pinned ${pin.version}; remove ${target} before reinstalling`,
      );
    }
    verifyBinaryVersion(target, pin, { env, spawnImpl });
    logger.log(`sonar-local ${pin.version} already verified at ${target}`);
    return target;
  }

  const archiveUrl = `${pin.baseUrl}/${asset.archive}`;
  const sidecarUrl = `${archiveUrl}.sha256`;
  const archive = await downloadReleaseAsset(
    archiveUrl,
    fetchImpl,
    MAX_RELEASE_ASSET_BYTES,
  );
  const sidecar = await downloadReleaseAsset(sidecarUrl, fetchImpl, 4096);
  validateSidecar(sidecar.toString('utf8'), asset);
  const archiveDigest = sha256(archive);
  if (archiveDigest !== asset.archiveSha256) {
    throw new Error(
      `release archive checksum mismatch for ${asset.archive} (expected ${asset.archiveSha256}, received ${archiveDigest})`,
    );
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'sonar-local-install-'));
  try {
    const archivePath = join(tempDir, asset.archive);
    writeFileSync(archivePath, archive);
    const listing = runChecked('tar', ['-tzf', archivePath], {
      env,
      spawnImpl,
      cwd: tempDir,
    });
    const verboseListing = runChecked('tar', ['-tvzf', archivePath], {
      env,
      spawnImpl,
      cwd: tempDir,
    });
    validateArchiveListing(listing, verboseListing, asset);
    const extractDir = join(tempDir, 'extract');
    mkdirSync(extractDir);
    runChecked('tar', ['-xzf', archivePath, '-C', extractDir, asset.binary], {
      env,
      spawnImpl,
      cwd: tempDir,
    });
    const extracted = join(extractDir, asset.binary);
    const extractedInfo = lstatSync(extracted);
    if (!extractedInfo.isFile() || extractedInfo.isSymbolicLink()) {
      throw new Error('extracted release binary is not a regular file');
    }
    const binaryDigest = sha256File(extracted);
    if (binaryDigest !== asset.binarySha256) {
      throw new Error(
        `extracted binary checksum mismatch (expected ${asset.binarySha256}, received ${binaryDigest})`,
      );
    }
    verifyBinaryVersion(extracted, pin, { env, spawnImpl, cwd: extractDir });
    mkdirSync(cacheDir, { recursive: true });
    const staged = join(cacheDir, `.${asset.binary}.${process.pid}.tmp`);
    try {
      copyFileSync(extracted, staged);
      chmodSync(staged, 0o755);
      renameSync(staged, target);
    } finally {
      rmSync(staged, { force: true });
    }
    verifyBinaryVersion(target, pin, { env, spawnImpl, cwd: cacheDir });
    logger.log(
      `installed sonar-local ${pin.version} (${platform}) at ${target}`,
    );
    return target;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export async function main(
  argv = process.argv.slice(2),
  { workspaceRoot = repositoryRoot, stderr = process.stderr } = {},
) {
  if (argv.length > 0) {
    stderr.write('sonar-local installer does not accept arguments.\n');
    return 1;
  }
  try {
    await installReleaseBinary({ workspaceRoot });
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`sonar-local install failed: ${message}\n`);
    return 2;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
