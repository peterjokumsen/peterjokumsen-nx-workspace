#!/usr/bin/env node
import { parseModeArgs, readJsonFile, runCliMain } from '../ci/cli-args.mjs';
import { isRecord } from '../ci/validation.mjs';
import {
  canonicalPullRequestNumber,
  getEnvironmentName,
  getSwaResource,
  loadDeploymentConfig,
} from './config.mjs';
import {
  createCleanupRoutes,
  createDeploymentRoutes,
  routeKey,
} from './route-deployment.mjs';

const BINDING_FIELDS = [
  'authorized',
  'operation',
  'environmentName',
  'deployEnvironment',
  'swaName',
  'resourceGroup',
  'artifactName',
  'runId',
  'runAttempt',
  'headSha',
  'artifactSha',
  'prNumber',
  'infrastructureChanged',
  'concurrencyKey',
  'credentialProfile',
  'approvalMode',
];

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function parseBinding(rawBinding) {
  if (isRecord(rawBinding)) {
    return rawBinding;
  }
  assert(
    typeof rawBinding === 'string' && rawBinding.length > 0,
    'A trusted project operation binding is required.',
  );
  const parsed = JSON.parse(rawBinding);
  assert(isRecord(parsed), 'Project operation binding must be an object.');
  return parsed;
}

function validateSuppliedBinding({ binding, app, operation, registry }) {
  assert(
    typeof app === 'string' && app.length > 0,
    'A registered application name is required.',
  );
  assert(
    typeof operation === 'string' && operation.length > 0,
    'An operation is required.',
  );
  assert(
    binding.authorized === true,
    `Route '${routeKey(app, operation)}' is not authorized.`,
  );
  assert(
    binding.operation === operation,
    `Binding operation '${String(binding.operation)}' does not match '${operation}'.`,
  );
  const expectedEnvironment = getEnvironmentName(registry, operation);
  assert(
    binding.environmentName === expectedEnvironment,
    `Environment '${String(binding.environmentName)}' is not the allowlisted '${expectedEnvironment}'.`,
  );
  const expectedResource = getSwaResource(registry, operation);
  assert(
    binding.swaName === expectedResource.swaName &&
      binding.resourceGroup === expectedResource.resourceGroup,
    `Resource target '${String(binding.swaName)}' / '${String(binding.resourceGroup)}' is not the registered '${expectedResource.swaName}' / '${expectedResource.resourceGroup}'.`,
  );
  if (operation === 'production') {
    assert(
      binding.deployEnvironment === 'production',
      'Production routes must target the production environment.',
    );
  } else {
    const prNumber = canonicalPullRequestNumber(binding.prNumber);
    assert(
      binding.deployEnvironment !== 'production' &&
        binding.deployEnvironment === String(prNumber),
      `Route '${routeKey(app, operation)}' must target the exact pull request preview environment '${prNumber}'.`,
    );
  }
  return expectedEnvironment;
}

function recomputeRoute({
  config,
  mode,
  context,
  manifest,
  livePrState,
  options,
}) {
  if (mode === 'cleanup') {
    assert(
      livePrState !== null && livePrState !== undefined,
      'Live pull request state is required for cleanup revalidation.',
    );
    return createCleanupRoutes({ config, event: context, livePrState });
  }
  return createDeploymentRoutes({
    config,
    manifest,
    context,
    currentMainSha: options.currentMainSha,
    prStateFile: options.prStateFile,
    authorization: options.authorization
      ? JSON.parse(options.authorization)
      : {},
  });
}

function assertSameBinding({ app, operation, supplied, expected }) {
  assert(
    expected,
    `Missing trusted binding for '${routeKey(app, operation)}'.`,
  );
  for (const field of BINDING_FIELDS) {
    assert(
      supplied[field] === expected[field],
      `Route '${routeKey(app, operation)}' ${field} is stale or does not match trusted routing at execution time.`,
    );
  }
}

export function revalidateProjectRoute({
  config,
  mode,
  context,
  manifest,
  livePrState = null,
  options,
}) {
  const app = options.app;
  const operation = options.operation;
  const registry = config.applications.find((entry) => entry.name === app);
  assert(registry, `Application '${app}' is not registered.`);
  const supplied = parseBinding(options.binding);
  const expectedEnvironment = validateSuppliedBinding({
    binding: supplied,
    app,
    operation,
    registry,
  });
  const result = recomputeRoute({
    config,
    mode,
    context,
    manifest,
    livePrState,
    options,
  });
  assert(result.validated, `Route revalidation failed: ${result.reason}`);
  const key = routeKey(app, operation);
  assert(
    result.authorizedRoutes.includes(key),
    `Route '${key}' is no longer authorized at execution time: ${result.reason}`,
  );
  const expected = result.projectBindings?.[app]?.[operation];
  assertSameBinding({ app, operation, supplied, expected });
  return {
    validated: true,
    app,
    operation,
    key,
    environmentName: expectedEnvironment,
    deployEnvironment: expected.deployEnvironment,
    concurrencyKey: expected.concurrencyKey,
    credentialProfile: expected.credentialProfile,
  };
}

function runCli(argv) {
  const { mode, options } = parseModeArgs(argv);
  const config = loadDeploymentConfig(options.workspaceRoot ?? process.cwd());
  const context = readJsonFile(options.contextFile);
  const result = revalidateProjectRoute({
    config,
    mode,
    context,
    manifest: options.manifest ? readJsonFile(options.manifest) : undefined,
    livePrState: options.prStateFile ? readJsonFile(options.prStateFile) : null,
    options,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

runCliMain(import.meta.url, runCli);
