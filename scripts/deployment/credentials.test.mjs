import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./credentials.mjs', import.meta.url));

test('missing environment-scoped credentials fail closed before Azure login', () => {
  const result = spawnSync(process.execPath, [script], {
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Missing environment-scoped Azure credentials/);
  assert.doesNotMatch(result.stdout, /client-secret-value/);
});

test('complete environment-scoped credentials pass without echoing values', () => {
  const result = spawnSync(process.execPath, [script], {
    env: {
      PATH: process.env.PATH,
      AZURE_CLIENT_ID: 'client-value',
      AZURE_TENANT_ID: 'tenant-value',
      AZURE_SUBSCRIPTION_ID: 'subscription-value',
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /credentials are present/);
  assert.doesNotMatch(
    result.stdout,
    /client-value|tenant-value|subscription-value/,
  );
});
