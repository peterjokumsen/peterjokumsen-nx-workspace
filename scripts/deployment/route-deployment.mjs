#!/usr/bin/env node
import { validateCiManifest } from '../ci/affected-manifest.mjs';
import { parseModeArgs, readJsonFile, runCliMain } from '../ci/cli-args.mjs';
import {
  compatibilityMatrixValues,
  coreOutputValues,
  writeResultOutput,
} from '../ci/github-output.mjs';
import { isRecord } from '../ci/validation.mjs';
import {
  ENVIRONMENT_OPERATIONS,
  createDeploymentIntents,
  getAllowlistedEnvironments,
  getEnvironmentName,
  getRequiredEnvironments,
  loadDeploymentConfig,
} from './config.mjs';
import {
  buildDisplayMatrices,
  resolvePullRequestState,
  validatePushContext,
  validateWorkflowContext,
} from './validate-manifest.mjs';

export const EXPECTED_REPOSITORY = 'peterjokumsen/peterjokumsen-nx-workspace';
export const EXPECTED_WORKFLOW = '.github/workflows/ci-all.yml';
export const PROJECT_LABELS = {
  blog: 'Blog',
  'bb-score': 'Baseball Score',
  'bullet-journal': 'Bullet Journal',
  'family-quest': 'Family Quest',
};

export function routeKey(app, operation) {
  return `${app}:${operation}`;
}

export function projectLabel(app) {
  return PROJECT_LABELS[app] ?? app;
}

function fail(reason) {
  return {
    validated: false,
    eligible: false,
    reason,
    event: '',
    sha: '',
    headSha: '',
    baseSha: '',
    runId: '',
    runAttempt: '',
    prNumber: null,
    routes: [],
    authorizedRoutes: [],
    bindingsByOperation: emptyBindings(),
    matrix: [],
    matrixShared: [],
    matrixIsolated: [],
    matrixIsolatedDisplay: [],
    summary: { registered: 0, authorized: 0, skipped: 0 },
  };
}

function emptyBindings() {
  return Object.fromEntries(ENVIRONMENT_OPERATIONS.map((op) => [op, {}]));
}

function skippedRoute(app, operation, reason) {
  return {
    app: app.name,
    project: app.project,
    label: projectLabel(app.name),
    operation,
    key: routeKey(app.name, operation),
    authorized: false,
    reason,
  };
}

function authorizedRoute({ app, operation, intent, runId, sha, manifestSha }) {
  const isPullRequest = intent.event === 'pull_request';
  const environmentName = getEnvironmentName(app, operation);
  return {
    app: app.name,
    project: app.project,
    label: projectLabel(app.name),
    operation,
    key: routeKey(app.name, operation),
    authorized: true,
    reason: `Authorized ${operation} for '${app.name}'.`,
    environmentName,
    approvalMode: operation === 'production' ? 'protected' : 'automatic',
    credentialProfile: app.credentials,
    deployEnvironment: isPullRequest
      ? String(intent.prNumber)
      : intent.deployEnvironment,
    artifactName: `app-artifact-${app.name}`,
    runId,
    sha,
    manifestSha,
    prNumber: intent.prNumber,
    infrastructureChanged: intent.infraChanged,
    concurrencyKey: isPullRequest ? `pr-${intent.prNumber}` : 'production',
  };
}

// Routes are derived exclusively from the trusted registry and the validated
// originating CI manifest. Display entries exist for every registered app and
// operation; denied entries carry no environment, artifact or credential data.
export function createDeploymentRoutes({
  config,
  manifest,
  context,
  currentMainSha,
  prStateFile,
  authorization = {},
}) {
  let validatedManifest;
  try {
    validatedManifest = validateCiManifest(manifest);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  if (!isRecord(context)) {
    return fail('Missing trusted workflow context.');
  }
  const run = context.workflow_run ?? context;
  const repository =
    context.repository?.full_name ??
    run.repository?.full_name ??
    validatedManifest.repository;
  const contextError = validateWorkflowContext(
    repository,
    run,
    validatedManifest,
  );
  if (contextError) {
    return fail(contextError);
  }
  if (run.head_repository?.full_name !== EXPECTED_REPOSITORY) {
    return fail(
      'Originating CI head repository is not the trusted repository.',
    );
  }
  const isPullRequest = run.event === 'pull_request';
  let pr = null;
  if (isPullRequest) {
    const prResult = resolvePullRequestState(run, validatedManifest, {
      prStateFile,
    });
    if (prResult.reason) {
      return fail(prResult.reason);
    }
    pr = prResult.pr;
    const runPrNumber = run.pull_requests?.[0]?.number;
    if (runPrNumber !== undefined && runPrNumber !== pr.number) {
      return fail(
        'Originating CI pull request number does not match manifest.',
      );
    }
  } else {
    const pushError = validatePushContext(run, validatedManifest, {
      currentMainSha,
    });
    if (pushError) {
      return fail(pushError);
    }
  }

  const effectiveAuthorization = isPullRequest
    ? { ...authorization, prState: 'OPEN' }
    : authorization;
  let intents;
  try {
    intents = createDeploymentIntents({
      config,
      manifest: validatedManifest,
      authorization: effectiveAuthorization,
      pr,
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }

  const intentByApp = new Map(intents.map((intent) => [intent.app, intent]));
  const deployable = new Set(validatedManifest.deployableProjects);
  const routes = [];
  for (const app of config.applications) {
    for (const operation of ENVIRONMENT_OPERATIONS) {
      routes.push(
        buildAppOperationRoute({
          app,
          operation,
          event: validatedManifest.source.event,
          deployable: deployable.has(app.name),
          intent: intentByApp.get(app.name),
          runId: validatedManifest.workflow.runId,
          sha: isPullRequest
            ? validatedManifest.source.headSha
            : validatedManifest.source.sha,
          manifestSha: validatedManifest.source.sha,
          authorization: effectiveAuthorization,
        }),
      );
    }
  }
  const bindingsByOperation = buildBindings(routes);
  const matrices = buildDisplayMatrices({
    config,
    intents,
    manifest: validatedManifest,
  });
  const authorizedRoutes = routes
    .filter((route) => route.authorized)
    .map((route) => route.key);
  return {
    validated: true,
    eligible: authorizedRoutes.length > 0,
    reason:
      authorizedRoutes.length > 0
        ? 'Eligible applications selected from the originating CI manifest.'
        : 'No authorized applications for this event.',
    event: validatedManifest.source.event,
    sha: validatedManifest.source.sha,
    headSha: validatedManifest.source.headSha,
    baseSha: validatedManifest.source.baseSha,
    runId: validatedManifest.workflow.runId,
    runAttempt: validatedManifest.workflow.runAttempt,
    prNumber: validatedManifest.source.pr?.number ?? null,
    routes,
    authorizedRoutes,
    bindingsByOperation,
    matrix: intents,
    ...matrices,
    summary: {
      registered: routes.length,
      authorized: authorizedRoutes.length,
      skipped: routes.length - authorizedRoutes.length,
    },
  };
}

function buildAppOperationRoute({
  app,
  operation,
  event,
  deployable,
  intent,
  runId,
  sha,
  manifestSha,
  authorization,
}) {
  if (operation === 'cleanup') {
    return skippedRoute(
      app,
      operation,
      'Cleanup requires a trusted pull request closed event.',
    );
  }
  if (!app.enabled) {
    return skippedRoute(
      app,
      operation,
      `Application '${app.name}' is disabled.`,
    );
  }
  const expectedEvent = operation === 'production' ? 'push' : 'pull_request';
  if (event !== expectedEvent) {
    return skippedRoute(
      app,
      operation,
      `Operation '${operation}' requires a ${expectedEvent} event.`,
    );
  }
  if (!deployable) {
    return skippedRoute(
      app,
      operation,
      `Application '${app.name}' is not affected by the originating CI run.`,
    );
  }
  const denial = operationDenialReason({
    app,
    operation,
    authorization,
  });
  if (denial) {
    return skippedRoute(app, operation, denial);
  }
  if (!intent) {
    return skippedRoute(
      app,
      operation,
      `Application '${app.name}' is not authorized for ${event}.`,
    );
  }
  try {
    return authorizedRoute({ app, operation, intent, runId, sha, manifestSha });
  } catch (error) {
    return skippedRoute(
      app,
      operation,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function operationDenialReason({ app, operation, authorization }) {
  if (operation === 'preview') {
    if (!app.preview.enabled) {
      return `Live pull request previews are disabled for '${app.name}'.`;
    }
    if (app.credentials !== 'shared') {
      return `Isolated preview credentials are not authorized for '${app.name}'.`;
    }
  }
  if (operation === 'staging' && app.staging?.enabled !== true) {
    return `Live staging deployment is not authorized for '${app.name}'.`;
  }
  if (operation === 'production') {
    if (!app.production.enabled) {
      return `Production deployment is disabled for '${app.name}'.`;
    }
    const variable = app.production.authorizationVariable;
    if (variable && authorization[variable] !== 'true') {
      return `Production authorization variable '${variable}' is not enabled.`;
    }
  }
  try {
    getEnvironmentName(app, operation);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return null;
}

function buildBindings(routes) {
  const bindings = emptyBindings();
  for (const route of routes) {
    if (!route.authorized) {
      continue;
    }
    bindings[route.operation][route.app] = {
      app: route.app,
      label: route.label,
      environmentName: route.environmentName,
      approvalMode: route.approvalMode,
      credentialProfile: route.credentialProfile,
      deployEnvironment: route.deployEnvironment,
      artifactName: route.artifactName,
      runId: route.runId,
      sha: route.sha,
      manifestSha: route.manifestSha,
      prNumber: route.prNumber,
      infrastructureChanged: route.infrastructureChanged,
      concurrencyKey: route.concurrencyKey,
    };
  }
  return bindings;
}

// Close-event cleanup never depends on CI completion or affected discovery.
export function createCleanupRoutes({ config, event }) {
  if (!isRecord(event)) {
    return fail('Missing trusted pull request closed event.');
  }
  const pr = event.pull_request;
  const repository = event.repository?.full_name;
  if (repository !== EXPECTED_REPOSITORY) {
    return fail('Close event repository is not the trusted repository.');
  }
  if (event.action !== 'closed' || !isRecord(pr)) {
    return fail('Cleanup requires a closed pull request event.');
  }
  const prNumber = Number(pr.number);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    return fail('Close event requires a positive pull request number.');
  }
  if (pr.base?.ref !== 'main' || pr.merged === undefined) {
    return fail('Close event must target main with an explicit merged state.');
  }
  if (pr.state !== 'closed') {
    return fail('Pull request is not closed.');
  }
  const routes = config.applications.map((app) =>
    buildCleanupRoute({ app, prNumber }),
  );
  const bindings = { cleanup: {} };
  for (const route of routes) {
    if (route.authorized) {
      bindings.cleanup[route.app] = {
        app: route.app,
        environmentName: route.environmentName,
        deployEnvironment: String(prNumber),
        prNumber,
        concurrencyKey: `pr-${prNumber}`,
        credentialProfile: route.credentialProfile,
        approvalMode: route.approvalMode,
      };
    }
  }
  const authorizedRoutes = routes
    .filter((route) => route.authorized)
    .map((route) => route.key);
  return {
    validated: true,
    eligible: authorizedRoutes.length > 0,
    reason: `Trusted cleanup for pull request #${prNumber}.`,
    event: 'pull_request_closed',
    prNumber,
    routes,
    authorizedRoutes,
    bindingsByOperation: { ...emptyBindings(), ...bindings },
    summary: {
      registered: routes.length,
      authorized: authorizedRoutes.length,
      skipped: routes.length - authorizedRoutes.length,
    },
  };
}

function buildCleanupRoute({ app, prNumber }) {
  if (!app.enabled || !app.cleanup.enabled) {
    return skippedRoute(
      app,
      'cleanup',
      app.cleanup.enabled
        ? `Application '${app.name}' is disabled.`
        : `Preview cleanup is disabled for '${app.name}'.`,
    );
  }
  try {
    const environmentName = getEnvironmentName(app, 'cleanup');
    return {
      app: app.name,
      project: app.project,
      label: projectLabel(app.name),
      operation: 'cleanup',
      key: routeKey(app.name, 'cleanup'),
      authorized: true,
      reason: `Authorized cleanup for '${app.name}' pull request #${prNumber}.`,
      environmentName,
      approvalMode: 'automatic',
      credentialProfile: app.credentials,
      deployEnvironment: String(prNumber),
      prNumber,
      concurrencyKey: `pr-${prNumber}`,
    };
  } catch (error) {
    return skippedRoute(
      app,
      'cleanup',
      error instanceof Error ? error.message : String(error),
    );
  }
}

export function preflightEnvironmentRegistry(config) {
  const allowlisted = getAllowlistedEnvironments(config);
  const required = getRequiredEnvironments(config);
  const bindings = config.applications.map((app) => ({
    app: app.name,
    environments: { ...app.environments },
    credentialProfile: app.credentials,
    federatedSubjectPrefix: `repo:${EXPECTED_REPOSITORY}:environment:`,
  }));
  return {
    validated: true,
    allowlistedEnvironments: allowlisted,
    requiredEnvironments: required,
    reservedEnvironments: allowlisted.filter(
      (name) => !required.includes(name),
    ),
    bindings,
  };
}

function githubOutputValues(result) {
  const bindings = result.bindingsByOperation ?? emptyBindings();
  return {
    ...coreOutputValues(result),
    routes: JSON.stringify(result.routes ?? []),
    authorized_routes: JSON.stringify(result.authorizedRoutes ?? []),
    bindings_preview: JSON.stringify(bindings.preview ?? {}),
    bindings_staging: JSON.stringify(bindings.staging ?? {}),
    bindings_cleanup: JSON.stringify(bindings.cleanup ?? {}),
    bindings_production: JSON.stringify(bindings.production ?? {}),
    ...compatibilityMatrixValues(result),
    summary: JSON.stringify(result.summary ?? {}),
  };
}

function writeOutput(options, result) {
  writeResultOutput(options, result, githubOutputValues(result));
  return result;
}

function runCli(argv) {
  const { mode, options } = parseModeArgs(argv);
  const config = loadDeploymentConfig(options.workspaceRoot ?? process.cwd());
  let result;
  switch (mode) {
    case 'route': {
      result = createDeploymentRoutes({
        config,
        manifest: readJsonFile(options.manifest),
        context: readJsonFile(options.contextFile),
        currentMainSha: options.currentMainSha,
        prStateFile: options.prStateFile,
        authorization: options.authorization
          ? JSON.parse(options.authorization)
          : {},
      });
      break;
    }
    case 'cleanup': {
      result = createCleanupRoutes({
        config,
        event: readJsonFile(options.contextFile),
      });
      break;
    }
    case 'preflight': {
      result = preflightEnvironmentRegistry(config);
      break;
    }
    default:
      throw new Error(`Unknown mode: ${mode ?? '(missing)'}`);
  }
  return writeOutput(options, result);
}

runCliMain(import.meta.url, runCli);
