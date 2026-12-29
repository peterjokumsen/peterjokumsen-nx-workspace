#!/usr/bin/env node
import { parseModeArgs, readJsonFile, runCliMain } from '../ci/cli-args.mjs';
import { getEnvironmentName, loadDeploymentConfig } from './config.mjs';
import {
  createCleanupRoutes,
  createDeploymentRoutes,
  routeKey,
} from './route-deployment.mjs';

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

export function revalidateProjectRoute({
  config,
  mode,
  context,
  manifest,
  options,
}) {
  const app = options.app;
  const operation = options.operation;
  assert(
    typeof app === 'string' && app.length > 0,
    'A registered application name is required.',
  );
  assert(
    typeof operation === 'string' && operation.length > 0,
    'An operation is required.',
  );
  const registry = config.applications.find((entry) => entry.name === app);
  assert(registry, `Application '${app}' is not registered.`);
  const expectedEnvironment = getEnvironmentName(registry, operation);
  assert(
    options.environmentName === expectedEnvironment,
    `Environment '${String(options.environmentName)}' is not the allowlisted '${expectedEnvironment}'.`,
  );

  const result =
    mode === 'cleanup'
      ? createCleanupRoutes({ config, event: context })
      : createDeploymentRoutes({
          config,
          manifest,
          context,
          currentMainSha: options.currentMainSha,
          prStateFile: options.prStateFile,
          authorization: options.authorization
            ? JSON.parse(options.authorization)
            : {},
        });
  assert(result.validated, `Route revalidation failed: ${result.reason}`);
  const key = routeKey(app, operation);
  assert(
    result.authorizedRoutes.includes(key),
    `Route '${key}' is no longer authorized at execution time: ${result.reason}`,
  );
  const bindings = result.bindingsByOperation[operation] ?? {};
  const binding = bindings[app];
  assert(binding, `Missing trusted binding for '${key}'.`);
  assert(
    binding.deployEnvironment === options.deployEnvironment,
    `Deploy environment for '${key}' does not match the validated target.`,
  );
  if (options.sha !== undefined) {
    assert(
      binding.sha === options.sha,
      `Exact SHA for '${key}' is stale at execution time.`,
    );
  }
  if (options.prNumber !== undefined) {
    assert(
      String(binding.prNumber ?? '') === String(options.prNumber),
      `Pull request number for '${key}' is stale at execution time.`,
    );
  }
  return {
    validated: true,
    app,
    operation,
    key,
    environmentName: expectedEnvironment,
    deployEnvironment: binding.deployEnvironment,
    concurrencyKey: binding.concurrencyKey,
    credentialProfile: binding.credentialProfile,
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
    options,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

runCliMain(import.meta.url, runCli);
