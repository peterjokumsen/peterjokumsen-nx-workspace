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

const STATIC_SITES_READ = 'Microsoft.Web/staticSites/read';
const STATIC_SITES_LIST_SECRETS =
  'Microsoft.Web/staticSites/listSecrets/action';
const PREVIEW_ENVIRONMENT_ACTIONS = [
  'Microsoft.Web/staticSites/builds/read',
  'Microsoft.Web/staticSites/builds/delete',
  'Microsoft.Web/staticSites/builds/operationResults/read',
];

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

export function buildIdentityMatrix(config) {
  const byName = new Map(
    config.applications.map((application) => [application.name, application]),
  );
  return getEnvironmentRequirements(config).map((requirement) => {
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

export function validateIdentityMatrix(config) {
  const matrix = buildIdentityMatrix(config);
  assertUniqueMatrixEntries(matrix);
  assertResourceIsolation(config, matrix);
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
