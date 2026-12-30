#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { EXPECTED_REPOSITORY } from '../ci/affected-manifest.mjs';
import { parseFlags, runCliMain } from '../ci/cli-args.mjs';
import { formatGithubOutput } from '../ci/github-output.mjs';
import {
  getEnvironmentRequirements,
  getSwaResource,
  loadDeploymentConfig,
} from './config.mjs';

export const AZURE_IDENTITY_AUDIENCE = 'api://AzureADTokenExchange';
export const AZURE_IDENTITY_ISSUER =
  'https://token.actions.githubusercontent.com';
export const INFRASTRUCTURE_MINIMUM_AZURE_CLI_VERSION = '2.76.0';
export const INFRASTRUCTURE_WHAT_IF_VALIDATION_LEVEL = 'ProviderNoRbac';

const STATIC_SITES_READ = 'Microsoft.Web/staticSites/read';
const STATIC_SITES_LIST_SECRETS =
  'Microsoft.Web/staticSites/listSecrets/action';
const PREVIEW_ENVIRONMENT_ACTIONS = [
  'Microsoft.Web/staticSites/builds/read',
  'Microsoft.Web/staticSites/builds/delete',
];

export const SUPPORTED_AZURE_RBAC_ACTIONS = Object.freeze(
  [
    'Microsoft.Resources/subscriptions/read',
    'Microsoft.Resources/subscriptions/resourceGroups/read',
    'Microsoft.Resources/subscriptions/resourceGroups/write',
    'Microsoft.Resources/deployments/read',
    'Microsoft.Resources/deployments/write',
    'Microsoft.Resources/deployments/operations/read',
    'Microsoft.Resources/deployments/whatIf/action',
    'Microsoft.Resources/deployments/validate/action',
    STATIC_SITES_READ,
    'Microsoft.Web/staticSites/write',
    'Microsoft.Web/staticSites/config/write',
    STATIC_SITES_LIST_SECRETS,
    ...PREVIEW_ENVIRONMENT_ACTIONS,
    'Microsoft.OperationalInsights/workspaces/read',
    'Microsoft.OperationalInsights/workspaces/write',
    'Microsoft.Insights/components/read',
    'Microsoft.Insights/components/write',
    'Microsoft.Network/dnsZones/read',
    'Microsoft.Network/dnsZones/CNAME/read',
    'Microsoft.Network/dnsZones/CNAME/write',
  ].sort((left, right) => left.localeCompare(right)),
);

export function assertSupportedAzureRbacActions(actions, label) {
  assert(
    Array.isArray(actions) && actions.length > 0,
    `${label} requires non-empty RBAC actions.`,
  );
  for (const action of actions) {
    assert(
      SUPPORTED_AZURE_RBAC_ACTIONS.includes(action),
      `${label} contains unsupported Azure RBAC action '${action}'.`,
    );
  }
}

const INFRASTRUCTURE_IDENTITIES = Object.freeze({
  'what-if': Object.freeze({
    identityName: 'azure-what-if-deployer',
    validationLevel: INFRASTRUCTURE_WHAT_IF_VALIDATION_LEVEL,
    minimumAzureCliVersion: INFRASTRUCTURE_MINIMUM_AZURE_CLI_VERSION,
    rbacActions: Object.freeze([
      'Microsoft.Resources/subscriptions/read',
      'Microsoft.Resources/subscriptions/resourceGroups/read',
      'Microsoft.Resources/deployments/read',
      'Microsoft.Resources/deployments/whatIf/action',
      'Microsoft.Resources/deployments/validate/action',
      'Microsoft.Web/staticSites/read',
      'Microsoft.OperationalInsights/workspaces/read',
      'Microsoft.Insights/components/read',
      'Microsoft.Network/dnsZones/read',
      'Microsoft.Network/dnsZones/CNAME/read',
    ]),
  }),
  provisioning: Object.freeze({
    identityName: 'azure-provisioning-deployer',
    rbacActions: Object.freeze([
      'Microsoft.Resources/subscriptions/read',
      'Microsoft.Resources/subscriptions/resourceGroups/read',
      'Microsoft.Resources/subscriptions/resourceGroups/write',
      'Microsoft.Resources/deployments/read',
      'Microsoft.Resources/deployments/write',
      'Microsoft.Resources/deployments/operations/read',
      'Microsoft.Resources/deployments/validate/action',
      'Microsoft.Resources/deployments/whatIf/action',
    ]),
    providerPermissionSets: Object.freeze([
      Object.freeze({
        kind: 'application-resource-group',
        roleName: 'azure-provisioning-app-provider',
        actions: Object.freeze([
          'Microsoft.Web/staticSites/read',
          'Microsoft.Web/staticSites/write',
          'Microsoft.Web/staticSites/config/write',
          'Microsoft.OperationalInsights/workspaces/read',
          'Microsoft.OperationalInsights/workspaces/write',
          'Microsoft.Insights/components/read',
          'Microsoft.Insights/components/write',
        ]),
      }),
      Object.freeze({
        kind: 'dns-resource-group',
        roleName: 'azure-provisioning-dns-provider',
        actions: Object.freeze([
          'Microsoft.Network/dnsZones/read',
          'Microsoft.Network/dnsZones/CNAME/read',
          'Microsoft.Network/dnsZones/CNAME/write',
        ]),
      }),
    ]),
  }),
});

const OPERATION_PERMISSIONS = Object.freeze({
  preview: Object.freeze({
    readDeploymentToken: true,
    deletePreviewEnvironment: true,
    provisionInfrastructure: false,
    rbacActions: Object.freeze([
      STATIC_SITES_READ,
      STATIC_SITES_LIST_SECRETS,
      ...PREVIEW_ENVIRONMENT_ACTIONS,
    ]),
  }),
  cleanup: Object.freeze({
    readDeploymentToken: false,
    deletePreviewEnvironment: true,
    provisionInfrastructure: false,
    rbacActions: Object.freeze([
      STATIC_SITES_READ,
      ...PREVIEW_ENVIRONMENT_ACTIONS,
    ]),
  }),
  production: Object.freeze({
    readDeploymentToken: true,
    deletePreviewEnvironment: false,
    provisionInfrastructure: false,
    rbacActions: Object.freeze([STATIC_SITES_READ, STATIC_SITES_LIST_SECRETS]),
  }),
  staging: Object.freeze({
    readDeploymentToken: true,
    deletePreviewEnvironment: false,
    provisionInfrastructure: false,
    rbacActions: Object.freeze([STATIC_SITES_READ, STATIC_SITES_LIST_SECRETS]),
  }),
});

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

export function environmentSecretPrefix(environmentName) {
  return String(environmentName)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
}

export function getEnvironmentSecretNames(environmentName) {
  const prefix = environmentSecretPrefix(environmentName);
  return {
    clientId: `${prefix}_AZURE_CLIENT_ID`,
    tenantId: `${prefix}_AZURE_TENANT_ID`,
    subscriptionId: `${prefix}_AZURE_SUBSCRIPTION_ID`,
  };
}

function buildInfrastructureIdentity(requirement) {
  const definition = INFRASTRUCTURE_IDENTITIES[requirement.operation];
  assert(
    definition,
    `Unknown infrastructure operation '${requirement.operation}'.`,
  );
  return {
    environment: requirement.name,
    app: 'infrastructure',
    scope: 'infrastructure',
    operation: requirement.operation,
    identityName: definition.identityName,
    credentialProfile: 'infrastructure',
    secretNames: getEnvironmentSecretNames(requirement.name),
    oidcSubject: `repo:${EXPECTED_REPOSITORY}:environment:${requirement.name}`,
    audience: AZURE_IDENTITY_AUDIENCE,
    issuer: AZURE_IDENTITY_ISSUER,
    protection: requirement.protection,
    resource: { scope: 'subscription' },
    permissions: {
      readDeploymentToken: false,
      deletePreviewEnvironment: false,
      provisionInfrastructure: requirement.operation === 'provisioning',
      ...(definition.validationLevel
        ? { validationLevel: definition.validationLevel }
        : {}),
      ...(definition.minimumAzureCliVersion
        ? { minimumAzureCliVersion: definition.minimumAzureCliVersion }
        : {}),
      rbacActions: [...definition.rbacActions],
      ...(definition.providerPermissionSets
        ? {
            providerPermissionSets: definition.providerPermissionSets.map(
              (set) => ({ ...set, actions: [...set.actions] }),
            ),
          }
        : {}),
    },
  };
}

export function buildIdentityMatrix(config) {
  const byName = new Map(
    config.applications.map((application) => [application.name, application]),
  );
  return getEnvironmentRequirements(config).map((requirement) => {
    if (requirement.app === 'infrastructure') {
      return buildInfrastructureIdentity(requirement);
    }
    const app = byName.get(requirement.app);
    return {
      environment: requirement.name,
      app: app.name,
      operation: requirement.operation,
      identityName: `${app.name}-${requirement.operation}-deployer`,
      credentialProfile: app.credentials,
      secretNames: getEnvironmentSecretNames(requirement.name),
      oidcSubject: `repo:${EXPECTED_REPOSITORY}:environment:${requirement.name}`,
      audience: AZURE_IDENTITY_AUDIENCE,
      issuer: AZURE_IDENTITY_ISSUER,
      protection: requirement.protection,
      resource: getSwaResource(app, requirement.operation),
      permissions: {
        ...OPERATION_PERMISSIONS[requirement.operation],
        rbacActions: [
          ...OPERATION_PERMISSIONS[requirement.operation].rbacActions,
        ],
      },
    };
  });
}

function assertUnique(values, label) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) {
      throw new Error(`Duplicate ${label} '${value}' in environment matrix.`);
    }
    seen.add(value);
  }
}

function assertUniqueMatrixEntries(matrix) {
  assertUnique(
    matrix.flatMap((entry) => Object.values(entry.secretNames)),
    'Azure identity secret name',
  );
  assertUnique(
    matrix.map((entry) => entry.identityName),
    'Azure identity name',
  );
  assertUnique(
    matrix.map((entry) => entry.oidcSubject),
    'Azure OIDC subject',
  );
}

function isOperationEnabled(app, operation) {
  if (operation === 'preview') {
    return app.preview?.enabled === true;
  }
  if (operation === 'cleanup') {
    return app.cleanup?.enabled === true;
  }
  return app.production?.enabled === true;
}

function assertEnabledOperationsRepresented(app, entries) {
  for (const operation of ['preview', 'cleanup', 'production']) {
    if (!isOperationEnabled(app, operation)) {
      continue;
    }
    assert(
      entries.some((entry) => entry.operation === operation),
      `Missing Azure identity matrix entry for '${app.name}:${operation}'.`,
    );
  }
}

function assertEntryTarget(entry, app, expected) {
  assert(
    entry.resource.swaName === expected.swaName &&
      entry.resource.resourceGroup === expected.resourceGroup,
    `Environment matrix for '${entry.environment}' must target '${app.name}' existing SWA resource '${expected.swaName}' / '${expected.resourceGroup}'.`,
  );
  assert(
    entry.permissions.provisionInfrastructure === false,
    `Identity for '${entry.environment}' must not receive application provisioning permissions.`,
  );
  if (entry.operation === 'cleanup') {
    assert(
      entry.permissions.readDeploymentToken === false,
      `Cleanup identity for '${entry.environment}' must not read the SWA deployment token.`,
    );
  }
}

function assertUniqueResourceOwners(entry, seen) {
  for (const [field, label] of [
    ['swaName', 'SWA resource'],
    ['resourceGroup', 'resource group'],
  ]) {
    const value = entry.resource[field];
    const owners = seen[field];
    const owner = owners.get(value);
    assert(
      owner === undefined || owner === entry.app,
      `Identity for '${entry.environment}' must not share ${label} '${value}' with '${owner}'.`,
    );
    owners.set(value, entry.app);
  }
}

function assertResourceIsolation(config, matrix) {
  const seen = {
    swaName: new Map(),
    resourceGroup: new Map(),
  };
  for (const app of config.applications) {
    const expected = getSwaResource(app, 'production');
    const entries = matrix.filter((entry) => entry.app === app.name);
    assertEnabledOperationsRepresented(app, entries);
    for (const entry of entries) {
      assertEntryTarget(entry, app, expected);
      assertUniqueResourceOwners(entry, seen);
    }
  }
}

function assertNoPrivilegedInfrastructureActions(actions, label) {
  assertSupportedAzureRbacActions(actions, label);
  for (const action of actions) {
    assert(
      !action.includes('*') &&
        !/\/(?:delete|listSecrets|roleAssignments|servicePrincipals)\//i.test(
          action,
        ) &&
        !/^Microsoft\.(?:Authorization|Graph)\//i.test(action),
      `${label} contains forbidden action '${action}'.`,
    );
  }
}

function assertInfrastructureIdentities(config, matrix) {
  const entries = matrix.filter((entry) => entry.app === 'infrastructure');
  assert(
    entries.length === 2,
    'Infrastructure identity matrix must have two entries.',
  );
  const whatIf = entries.find((entry) => entry.operation === 'what-if');
  const provisioning = entries.find(
    (entry) => entry.operation === 'provisioning',
  );
  assert(whatIf && provisioning, 'Missing infrastructure identity entry.');
  assert(
    whatIf.environment === config.infrastructure.environments.whatIf &&
      provisioning.environment ===
        config.infrastructure.environments.provisioning,
    'Infrastructure identities must use canonical environment names.',
  );
  assert(
    whatIf.identityName === 'azure-what-if-deployer' &&
      provisioning.identityName === 'azure-provisioning-deployer',
    'Infrastructure identities must use canonical identity names.',
  );
  assert(
    whatIf.secretNames.clientId === 'AZURE_WHAT_IF_AZURE_CLIENT_ID' &&
      provisioning.secretNames.clientId ===
        'AZURE_PROVISIONING_AZURE_CLIENT_ID',
    'Infrastructure identities must use canonical environment secret names.',
  );
  assert(
    whatIf.permissions.validationLevel ===
      INFRASTRUCTURE_WHAT_IF_VALIDATION_LEVEL &&
      whatIf.permissions.minimumAzureCliVersion ===
        INFRASTRUCTURE_MINIMUM_AZURE_CLI_VERSION,
    'What-if identity must require supported ProviderNoRbac validation.',
  );
  assert(
    whatIf.permissions.provisionInfrastructure === false &&
      provisioning.permissions.provisionInfrastructure === true,
    'Only provisioning infrastructure identity may provision.',
  );
  assert(
    whatIf.permissions.readDeploymentToken === false &&
      provisioning.permissions.readDeploymentToken === false &&
      whatIf.permissions.deletePreviewEnvironment === false &&
      provisioning.permissions.deletePreviewEnvironment === false,
    'Infrastructure identities must not access SWA tokens or preview deletion.',
  );
  assertNoPrivilegedInfrastructureActions(
    whatIf.permissions.rbacActions,
    whatIf.identityName,
  );
  assertNoPrivilegedInfrastructureActions(
    provisioning.permissions.rbacActions,
    provisioning.identityName,
  );
  assert(
    whatIf.permissions.rbacActions.includes(
      'Microsoft.Resources/deployments/whatIf/action',
    ) &&
      whatIf.permissions.rbacActions.includes(
        'Microsoft.Resources/deployments/validate/action',
      ) &&
      whatIf.permissions.rbacActions.every(
        (action) =>
          action.endsWith('/read') ||
          action.endsWith('/whatIf/action') ||
          action.endsWith('/validate/action'),
      ),
    'What-if identity must remain management-plane read-only with explicit what-if/validate permissions.',
  );
  assert(
    !provisioning.permissions.rbacActions.some((action) =>
      /\/(?:delete|listSecrets|roleAssignments)\//i.test(action),
    ) && provisioning.permissions.rbacActions.every((action) => action !== '/'),
    'Provisioning identity must not receive deletion, token or RBAC escalation.',
  );
  const providerSets = provisioning.permissions.providerPermissionSets ?? [];
  assert(
    providerSets.length === 2 &&
      providerSets.some((set) => set.kind === 'application-resource-group') &&
      providerSets.some((set) => set.kind === 'dns-resource-group'),
    'Provisioning provider permissions must be separately scoped sets.',
  );
  for (const set of providerSets) {
    assertNoPrivilegedInfrastructureActions(
      set.actions,
      `provider permission set '${set.kind}'`,
    );
  }
}

export function validateIdentityMatrix(config) {
  const matrix = buildIdentityMatrix(config);
  assertUniqueMatrixEntries(matrix);
  assertResourceIsolation(config, matrix);
  for (const entry of matrix) {
    assertSupportedAzureRbacActions(
      entry.permissions.rbacActions,
      `Identity '${entry.identityName}'`,
    );
  }
  assertInfrastructureIdentities(config, matrix);
  return matrix;
}

function runCli(argv) {
  const [mode, ...rest] = argv;
  const options = parseFlags(rest);
  if (mode !== 'matrix') {
    throw new Error(`Unknown identity mode: ${mode ?? '(missing)'}`);
  }
  const config = loadDeploymentConfig(options.workspaceRoot ?? process.cwd());
  const matrix = validateIdentityMatrix(config);
  if (options.githubOutput) {
    appendFileSync(
      options.githubOutput,
      formatGithubOutput({ identity_matrix: JSON.stringify(matrix) }),
    );
  }
  process.stdout.write(`${JSON.stringify(matrix)}\n`);
}

runCliMain(import.meta.url, runCli);
