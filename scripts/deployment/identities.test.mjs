import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadDeploymentConfig } from './config.mjs';
import { verifyAzureCredentials } from './credentials.mjs';
import {
  buildIdentityMatrix,
  getEnvironmentSecretNames,
  validateIdentityMatrix,
} from './identities.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const config = loadDeploymentConfig(workspaceRoot);

test('identity matrix provides unique environment secrets and isolated preview resources', () => {
  const matrix = validateIdentityMatrix(config);
  assert.equal(matrix.length, 10);
  const names = matrix.flatMap((entry) => Object.values(entry.secretNames));
  assert.equal(new Set(names).size, names.length);
  for (const entry of matrix) {
    assert.equal(
      entry.oidcSubject,
      `repo:peterjokumsen/peterjokumsen-nx-workspace:environment:${entry.environment}`,
    );
    assert.equal(entry.audience, 'api://AzureADTokenExchange');
    assert.equal(
      entry.secretNames.clientId,
      `${entry.environment.toUpperCase().replaceAll('-', '_')}_AZURE_CLIENT_ID`,
    );
  }
  for (const appName of ['blog', 'bb-score', 'bullet-journal']) {
    const preview = matrix.find(
      (entry) => entry.app === appName && entry.operation === 'preview',
    );
    const cleanup = matrix.find(
      (entry) => entry.app === appName && entry.operation === 'cleanup',
    );
    const production = matrix.find(
      (entry) => entry.app === appName && entry.operation === 'production',
    );
    assert.equal(preview.resource.swaName, `${appName}-preview-static-web-app`);
    assert.deepEqual(cleanup.resource, preview.resource);
    assert.equal(production.resource.swaName, `${appName}-static-web-app`);
    assert.notEqual(preview.resource.swaName, production.resource.swaName);
    assert.notEqual(
      preview.resource.resourceGroup,
      production.resource.resourceGroup,
    );
    assert.notEqual(preview.identityName, cleanup.identityName);
    assert.notEqual(cleanup.identityName, production.identityName);
  }
  assert.deepEqual(getEnvironmentSecretNames('bullet-journal-production'), {
    clientId: 'BULLET_JOURNAL_PRODUCTION_AZURE_CLIENT_ID',
    tenantId: 'BULLET_JOURNAL_PRODUCTION_AZURE_TENANT_ID',
    subscriptionId: 'BULLET_JOURNAL_PRODUCTION_AZURE_SUBSCRIPTION_ID',
  });
  assert.deepEqual(buildIdentityMatrix(config), matrix);
});

test('deployment registry rejects preview targeting production SWA resource', () => {
  const invalid = structuredClone(config);
  const blog = invalid.applications.find((app) => app.name === 'blog');
  blog.preview.resourceName = 'blog-static-web-app';
  assert.throws(
    () => validateIdentityMatrix(invalid),
    /separate SWA resource|production SWA resource/,
  );
  const missing = structuredClone(config);
  delete missing.applications[0].preview.resourceName;
  assert.throws(
    () => buildIdentityMatrix(missing),
    /Missing preview SWA resource mapping/,
  );
});

test('credential verification fails closed when environment secrets are missing', () => {
  const missing = verifyAzureCredentials({});
  assert.equal(missing.valid, false);
  assert.deepEqual(missing.missing, [
    'AZURE_CLIENT_ID',
    'AZURE_TENANT_ID',
    'AZURE_SUBSCRIPTION_ID',
  ]);
  assert.match(missing.reason, /Missing environment-scoped Azure credentials/);
  const partial = verifyAzureCredentials({
    AZURE_CLIENT_ID: 'client',
    AZURE_TENANT_ID: 'tenant',
    AZURE_SUBSCRIPTION_ID: '',
  });
  assert.equal(partial.valid, false);
  assert.deepEqual(partial.missing, ['AZURE_SUBSCRIPTION_ID']);
  const complete = verifyAzureCredentials({
    AZURE_CLIENT_ID: 'client',
    AZURE_TENANT_ID: 'tenant',
    AZURE_SUBSCRIPTION_ID: 'subscription',
  });
  assert.equal(complete.valid, true);
  assert.deepEqual(complete.missing, []);
});
