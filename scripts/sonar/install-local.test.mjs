import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanupTempDir, makeTempDir } from '../ci/test-helpers.mjs';
import {
  installReleaseBinary,
  validateArchiveListing,
  validateSidecar,
} from './install-local.mjs';
import { loadReleasePin } from './local.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const realPin = loadReleasePin(workspaceRoot);
const silentLogger = { log() {} };

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function fakeResponse(buffer) {
  return Promise.resolve({
    ok: true,
    arrayBuffer: () => Promise.resolve(buffer),
  });
}

function sidecarFor(asset, digest = asset.archiveSha256) {
  return `${digest}  ${asset.archive}\n`;
}

function releaseFetch(pin, asset, archive, sidecar) {
  return (url) => {
    if (url === `${pin.baseUrl}/${asset.archive}`) {
      return fakeResponse(archive);
    }
    if (url === `${pin.baseUrl}/${asset.archive}.sha256`) {
      return fakeResponse(Buffer.from(sidecar));
    }
    throw new Error(`unexpected URL ${url}`);
  };
}

function installOptions(workspace, pin, fetchImpl) {
  return {
    workspaceRoot: workspace,
    pin,
    platform: 'linux-amd64',
    env: process.env,
    fetchImpl,
    logger: silentLogger,
  };
}

function buildFakeRelease() {
  const dir = makeTempDir('sonar-release-asset-');
  const pin = structuredClone(realPin);
  const asset = pin.assets['linux-amd64'];
  const binary = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') {
  console.log('sonar-local ${pin.version}');
  process.exit(0);
}
process.exit(0);
`;
  writeFileSync(join(dir, asset.binary), binary);
  chmodSync(join(dir, asset.binary), 0o755);
  const archivePath = join(dir, asset.archive);
  const tar = spawnSync('tar', ['-czf', archivePath, '-C', dir, asset.binary], {
    encoding: 'utf8',
  });
  assert.equal(tar.status, 0, tar.stderr);
  const archive = readFileSync(archivePath);
  asset.archiveSha256 = sha256(archive);
  asset.binarySha256 = sha256(binary);
  return { dir, pin, asset, archive };
}

test('archive and sidecar validation fails closed on unsafe or mismatched inputs', () => {
  const asset = realPin.assets['linux-amd64'];
  assert.equal(validateSidecar(sidecarFor(asset), asset), asset.archiveSha256);
  assert.throws(
    () => validateSidecar(sidecarFor(asset, '0'.repeat(64)), asset),
    /digest mismatch/,
  );
  assert.throws(() => validateSidecar('', asset), /exactly one line/);
  assert.throws(
    () =>
      validateArchiveListing(
        '../escape\n',
        '-rwxr-xr-x 0 0 1 Jan 1 00:00 ../escape\n',
        asset,
      ),
    /only sonar-local/,
  );
  assert.throws(
    () =>
      validateArchiveListing(
        'sonar-local\nextra\n',
        '-rwxr-xr-x 0 0 1 Jan 1 00:00 sonar-local\n-rwxr-xr-x 0 0 1 Jan 1 00:00 extra\n',
        asset,
      ),
    /only sonar-local/,
  );
  assert.throws(
    () =>
      validateArchiveListing(
        'sonar-local\n',
        'lrwxrwxrwx 0 0 1 Jan 1 00:00 sonar-local\n',
        asset,
      ),
    /regular file/,
  );
});

test('installer verifies release archive, safe extraction, binary digest and exact version', async () => {
  const { dir, pin, asset, archive } = buildFakeRelease();
  const workspace = makeTempDir('sonar-install-workspace-');
  try {
    const fetchImpl = releaseFetch(pin, asset, archive, sidecarFor(asset));
    const target = await installReleaseBinary(
      installOptions(workspace, pin, fetchImpl),
    );
    assert.ok(existsSync(target));
    assert.equal(sha256(readFileSync(target)), asset.binarySha256);
    const second = await installReleaseBinary(
      installOptions(workspace, pin, () => {
        throw new Error('existing verified cache should not download');
      }),
    );
    assert.equal(second, target);

    writeFileSync(target, 'tampered-cache');
    await assert.rejects(
      () => installReleaseBinary(installOptions(workspace, pin, fetchImpl)),
      /checksum does not match/,
    );
  } finally {
    cleanupTempDir(dir);
    cleanupTempDir(workspace);
  }
});

test('installer rejects sidecar or archive checksum mismatches before extraction', async () => {
  const { dir, pin, asset, archive } = buildFakeRelease();
  const workspace = makeTempDir('sonar-install-invalid-');
  try {
    const wrongSidecar = releaseFetch(
      pin,
      asset,
      archive,
      sidecarFor(asset, '0'.repeat(64)),
    );
    await assert.rejects(
      () => installReleaseBinary(installOptions(workspace, pin, wrongSidecar)),
      /checksum sidecar digest mismatch/,
    );
    const wrongArchive = releaseFetch(
      pin,
      asset,
      Buffer.from('not-the-archive'),
      sidecarFor(asset),
    );
    await assert.rejects(
      () => installReleaseBinary(installOptions(workspace, pin, wrongArchive)),
      /release archive checksum mismatch/,
    );
  } finally {
    cleanupTempDir(dir);
    cleanupTempDir(workspace);
  }
});
