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
    const resourceOperation =
      requirement.operation === 'production' ? 'production' : 'preview';
    return {
      environment: requirement.name,
      app: app.name,
      operation: requirement.operation,
      identityName: `${app.name}-${requirement.operation}-deployer`,
      credentialProfile: app.credentials,
      secretNames: getEnvironmentSecretNames(requirement.name),
      oidcSubject: `repo:${EXPECTED_REPOSITORY}:environment:${requirement.name}`,
      audience: AZURE_IDENTITY_AUDIENCE,
      protection: requirement.protection,
      resource: getSwaResource(app, resourceOperation),
    };
  });
}

export function validateIdentityMatrix(config) {
  const matrix = buildIdentityMatrix(config);
  const seenSecrets = new Set();
  const seenSubjects = new Set();
  for (const entry of matrix) {
    for (const secretName of Object.values(entry.secretNames)) {
      if (seenSecrets.has(secretName)) {
        throw new Error(
          `Duplicate Azure identity secret name '${secretName}' in environment matrix.`,
        );
      }
      seenSecrets.add(secretName);
    }
    if (seenSubjects.has(entry.oidcSubject)) {
      throw new Error(
        `Duplicate Azure OIDC subject '${entry.oidcSubject}' in environment matrix.`,
      );
    }
    seenSubjects.add(entry.oidcSubject);
  }
  for (const app of config.applications) {
    if (app.preview?.enabled !== true) {
      continue;
    }
    const production = getSwaResource(app, 'production');
    for (const operation of ['preview', 'cleanup']) {
      const target = matrix.find(
        (entry) => entry.app === app.name && entry.operation === operation,
      );
      if (!target) {
        throw new Error(
          `Missing Azure identity matrix entry for '${app.name}:${operation}'.`,
        );
      }
      if (
        target.resource.swaName === production.swaName ||
        target.resource.resourceGroup === production.resourceGroup
      ) {
        throw new Error(
          `Environment matrix for '${app.name}:${operation}' must not share a production SWA resource or resource group.`,
        );
      }
    }
  }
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
