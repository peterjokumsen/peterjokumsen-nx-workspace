import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadDeploymentConfig } from './config.mjs';
import { verifyAzureCredentials } from './credentials.mjs';
import {
  buildIdentityMatrix,
  getEnvironmentSecretNames,
  SUPPORTED_AZURE_RBAC_ACTIONS,
  validateIdentityMatrix,
} from './identities.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const config = loadDeploymentConfig(workspaceRoot);

test('identity matrix provides unique environment secrets for app SWA and infrastructure identities', () => {
  const matrix = validateIdentityMatrix(config);
  assert.equal(matrix.length, 12);
  const names = matrix.flatMap((entry) => Object.values(entry.secretNames));
  assert.equal(new Set(names).size, names.length);
  const identityNames = matrix.map((entry) => entry.identityName);
  assert.equal(new Set(identityNames).size, identityNames.length);
  for (const entry of matrix) {
    assert.equal(
      entry.oidcSubject,
      `repo:peterjokumsen/peterjokumsen-nx-workspace:environment:${entry.environment}`,
    );
    assert.equal(entry.issuer, 'https://token.actions.githubusercontent.com');
    assert.equal(entry.audience, 'api://AzureADTokenExchange');
    assert.equal(
      entry.secretNames.clientId,
      `${entry.environment.toUpperCase().replaceAll('-', '_')}_AZURE_CLIENT_ID`,
    );
    if (entry.app !== 'infrastructure') {
      assert.equal(entry.permissions.provisionInfrastructure, false);
    }
    assert.ok(entry.permissions.rbacActions.length > 0);
    assert.ok(
      entry.permissions.rbacActions.every((action) => !action.includes('*')),
    );
  }
  const whatIf = matrix.find((entry) => entry.environment === 'azure-what-if');
  const provisioning = matrix.find(
    (entry) => entry.environment === 'azure-provisioning',
  );
  assert.equal(whatIf.identityName, 'azure-what-if-deployer');
  assert.equal(provisioning.identityName, 'azure-provisioning-deployer');
  assert.deepEqual(whatIf.secretNames, {
    clientId: 'AZURE_WHAT_IF_AZURE_CLIENT_ID',
    tenantId: 'AZURE_WHAT_IF_AZURE_TENANT_ID',
    subscriptionId: 'AZURE_WHAT_IF_AZURE_SUBSCRIPTION_ID',
  });
  assert.deepEqual(provisioning.secretNames, {
    clientId: 'AZURE_PROVISIONING_AZURE_CLIENT_ID',
    tenantId: 'AZURE_PROVISIONING_AZURE_TENANT_ID',
    subscriptionId: 'AZURE_PROVISIONING_AZURE_SUBSCRIPTION_ID',
  });
  assert.equal(whatIf.permissions.validationLevel, 'ProviderNoRbac');
  assert.equal(whatIf.permissions.minimumAzureCliVersion, '2.76.0');
  assert.equal(whatIf.permissions.provisionInfrastructure, false);
  assert.equal(provisioning.permissions.provisionInfrastructure, true);
  assert.ok(
    whatIf.permissions.rbacActions.includes(
      'Microsoft.Resources/deployments/whatIf/action',
    ),
  );
  assert.ok(
    whatIf.permissions.rbacActions.every(
      (action) =>
        action.endsWith('/read') ||
        action.endsWith('/whatIf/action') ||
        action.endsWith('/validate/action'),
    ),
  );
  assert.ok(
    provisioning.permissions.rbacActions.includes(
      'Microsoft.Resources/subscriptions/resourceGroups/write',
    ),
  );
  for (const entry of [whatIf, provisioning]) {
    assert.equal(entry.permissions.readDeploymentToken, false);
    assert.equal(entry.permissions.deletePreviewEnvironment, false);
    assert.ok(
      !entry.permissions.rbacActions.some((action) =>
        /\/(?:delete|listSecrets|roleAssignments)\//.test(action),
      ),
    );
  }
  assert.equal(provisioning.permissions.providerPermissionSets.length, 2);
  const allActions = [
    ...matrix.flatMap((entry) => entry.permissions.rbacActions),
    ...provisioning.permissions.providerPermissionSets.flatMap(
      (set) => set.actions,
    ),
  ];
  for (const action of allActions) {
    assert.ok(
      SUPPORTED_AZURE_RBAC_ACTIONS.includes(action),
      `Unsupported action in canonical matrix: ${action}`,
    );
  }
  for (const unsupported of [
    'Microsoft.Web/staticSites/builds/operationResults/read',
    'Microsoft.Web/staticSites/config/read',
  ]) {
    assert.ok(!allActions.includes(unsupported));
    assert.ok(!SUPPORTED_AZURE_RBAC_ACTIONS.includes(unsupported));
  }
  for (const set of provisioning.permissions.providerPermissionSets) {
    assert.ok(
      set.actions.every(
        (action) => !/\/(?:delete|listSecrets|roleAssignments)\//.test(action),
      ),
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
    const expected = {
      swaName: `${appName}-static-web-app`,
      resourceGroup: `${appName}-swa-rg`,
    };
    assert.deepEqual(preview.resource, expected);
    assert.deepEqual(cleanup.resource, expected);
    assert.deepEqual(production.resource, expected);
    assert.equal(preview.permissions.readDeploymentToken, true);
    assert.equal(preview.permissions.deletePreviewEnvironment, true);
    assert.equal(cleanup.permissions.readDeploymentToken, false);
    assert.equal(cleanup.permissions.deletePreviewEnvironment, true);
    assert.equal(production.permissions.readDeploymentToken, true);
    assert.equal(production.permissions.deletePreviewEnvironment, false);
    assert.ok(
      !cleanup.permissions.rbacActions.includes(
        'Microsoft.Web/staticSites/listSecrets/action',
      ),
    );
    assert.ok(
      !production.permissions.rbacActions.includes(
        'Microsoft.Web/staticSites/builds/delete',
      ),
    );
    assert.ok(
      production.permissions.rbacActions.includes(
        'Microsoft.Web/staticSites/listSecrets/action',
      ),
    );
    assert.notEqual(preview.identityName, cleanup.identityName);
    assert.notEqual(cleanup.identityName, production.identityName);
    assert.notEqual(preview.environment, cleanup.environment);
    assert.notEqual(preview.environment, production.environment);
  }
  const familyQuestEntries = matrix.filter(
    (entry) => entry.app === 'family-quest',
  );
  assert.equal(familyQuestEntries.length, 1);
  assert.equal(familyQuestEntries[0].environment, 'family-quest-production');
  assert.deepEqual(familyQuestEntries[0].resource, {
    swaName: 'family-quest-static-web-app',
    resourceGroup: 'family-quest-swa-rg',
  });
  assert.deepEqual(getEnvironmentSecretNames('bullet-journal-production'), {
    clientId: 'BULLET_JOURNAL_PRODUCTION_AZURE_CLIENT_ID',
    tenantId: 'BULLET_JOURNAL_PRODUCTION_AZURE_TENANT_ID',
    subscriptionId: 'BULLET_JOURNAL_PRODUCTION_AZURE_SUBSCRIPTION_ID',
  });
  assert.deepEqual(buildIdentityMatrix(config), matrix);
});

test('identity matrix rejects missing, foreign and cross-application resource mappings', () => {
  const missing = structuredClone(config);
  delete missing.applications[0].production.resourceName;
  assert.throws(
    () => buildIdentityMatrix(missing),
    /SWA resource mapping|production\.resourceName/,
  );

  const foreign = structuredClone(config);
  const blog = foreign.applications.find((app) => app.name === 'blog');
  blog.production.resourceName = 'bb-score-static-web-app';
  blog.production.resourceGroup = 'bb-score-swa-rg';
  assert.throws(
    () => validateIdentityMatrix(foreign),
    /existing SWA resource 'blog-static-web-app'/,
  );

  const shared = structuredClone(config);
  const bbScore = shared.applications.find((app) => app.name === 'bb-score');
  const blogApp = shared.applications.find((app) => app.name === 'blog');
  bbScore.production.resourceName = blogApp.production.resourceName;
  bbScore.production.resourceGroup = blogApp.production.resourceGroup;
  assert.throws(() => validateIdentityMatrix(shared), /existing SWA resource/);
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
