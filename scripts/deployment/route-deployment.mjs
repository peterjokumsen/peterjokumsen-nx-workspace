#!/usr/bin/env node
import { validateCiManifest } from '../ci/affected-manifest.mjs';
import { parseModeArgs, readJsonFile, runCliMain } from '../ci/cli-args.mjs';
import { coreOutputValues, writeResultOutput } from '../ci/github-output.mjs';
import { isRecord } from '../ci/validation.mjs';
import {
  ENVIRONMENT_OPERATIONS,
  EXPECTED_REPOSITORY,
  canonicalPullRequestNumber,
  createDeploymentIntents,
  getAllowlistedEnvironments,
  getEnvironmentName,
  getRequiredEnvironments,
  getSwaOperationTarget,
  getSwaResource,
  loadDeploymentConfig,
} from './config.mjs';
import {
  validateGitHubEnvironments,
  validateProvisioningEnvironment,
} from './environments.mjs';
import { validateIdentityMatrix } from './identities.mjs';
import {
  resolvePullRequestState,
  validatePushContext,
  validateWorkflowContext,
} from './validate-manifest.mjs';

export { EXPECTED_REPOSITORY };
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

export function projectOutputKey(app) {
  return `project_${String(app).replace(/[^a-zA-Z0-9]/g, '_')}`;
}

function fail(reason) {
  return {
    validated: false,
    eligible: false,
    reason,
    event: '',
    sha: '',
    headSha: '',
    artifactSha: '',
    baseSha: '',
    runId: '',
    runAttempt: '',
    prNumber: null,
    routes: [],
    authorizedRoutes: [],
    bindingsByOperation: emptyBindings(),
    projectBindings: {},
    infrastructureChanged: false,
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

function authorizedRoute({ app, operation, intent, manifest }) {
  const isPullRequest = intent.event === 'pull_request';
  const environmentName = getEnvironmentName(app, operation);
  const target = getSwaOperationTarget(app, operation, {
    prNumber: isPullRequest ? intent.prNumber : undefined,
  });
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
    deployEnvironment: target.deployEnvironment,
    swaName: target.swaName,
    resourceGroup: target.resourceGroup,
    artifactName: `app-artifact-${app.name}`,
    runId: manifest.workflow.runId,
    runAttempt: manifest.workflow.runAttempt,
    headSha: manifest.source.headSha,
    artifactSha: manifest.source.sha,
    prNumber: intent.prNumber,
    infrastructureChanged: intent.infraChanged,
    concurrencyKey: isPullRequest ? `pr-${intent.prNumber}` : 'production',
  };
}

function validateDeploymentInputs({ manifest, context }) {
  let validatedManifest;
  try {
    validatedManifest = validateCiManifest(manifest);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  if (!isRecord(context)) {
    return { error: 'Missing trusted workflow context.' };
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
    return { error: contextError };
  }
  if (run.head_repository?.full_name !== EXPECTED_REPOSITORY) {
    return {
      error: 'Originating CI head repository is not the trusted repository.',
    };
  }
  return { manifest: validatedManifest, run };
}

function validatePullRequestOrigin(run, manifest, prStateFile) {
  const prResult = resolvePullRequestState(run, manifest, { prStateFile });
  if (prResult.reason) {
    return { error: prResult.reason };
  }
  const runPrNumber = run.pull_requests?.[0]?.number;
  if (runPrNumber !== undefined && runPrNumber !== prResult.pr.number) {
    return {
      error: 'Originating CI pull request number does not match manifest.',
    };
  }
  const payloadHeadSha = run.pull_requests?.[0]?.head?.sha;
  if (
    payloadHeadSha !== undefined &&
    payloadHeadSha !== manifest.source.headSha
  ) {
    return {
      error: 'Originating CI pull request head SHA does not match manifest.',
    };
  }
  if (run.head_sha !== manifest.source.headSha) {
    return {
      error:
        'Originating CI run head SHA does not match the pull request head SHA.',
    };
  }
  if (manifest.source.pr.baseRef !== 'main') {
    return {
      error: 'Originating CI pull request does not target main.',
    };
  }
  if (
    typeof run.head_branch === 'string' &&
    run.head_branch.length > 0 &&
    run.head_branch !== manifest.source.pr.headRef
  ) {
    return {
      error: 'Originating CI pull request head ref does not match manifest.',
    };
  }
  return { pr: prResult.pr };
}

function resolveOriginContext({ run, manifest, currentMainSha, prStateFile }) {
  const isPullRequest = run.event === 'pull_request';
  if (!isPullRequest) {
    const pushError = validatePushContext(run, manifest, {
      currentMainSha,
    });
    return pushError ? { error: pushError } : { isPullRequest, pr: null };
  }
  const pullRequest = validatePullRequestOrigin(run, manifest, prStateFile);
  return pullRequest.error
    ? pullRequest
    : { isPullRequest, pr: pullRequest.pr };
}

function buildAppOperationRoute({
  app,
  operation,
  manifest,
  deployable,
  intent,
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
  if (manifest.source.event !== expectedEvent) {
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
  const denial = operationDenialReason({ app, operation, authorization });
  if (denial) {
    return skippedRoute(app, operation, denial);
  }
  if (!intent) {
    return skippedRoute(
      app,
      operation,
      `Application '${app.name}' is not authorized for ${manifest.source.event}.`,
    );
  }
  try {
    return authorizedRoute({ app, operation, intent, manifest });
  } catch (error) {
    return skippedRoute(
      app,
      operation,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function previewDenialReason(app) {
  if (!app.preview.enabled) {
    return `Live pull request previews are disabled for '${app.name}'.`;
  }
  if (app.credentials !== 'shared') {
    return `Isolated preview credentials are not authorized for '${app.name}'.`;
  }
  return null;
}

function productionDenialReason(app, authorization) {
  if (!app.production.enabled) {
    return `Production deployment is disabled for '${app.name}'.`;
  }
  const variable = app.production.authorizationVariable;
  if (variable && authorization[variable] !== 'true') {
    return `Production authorization variable '${variable}' is not enabled.`;
  }
  return null;
}

function operationDenialReason({ app, operation, authorization }) {
  if (operation === 'preview') {
    return previewDenialReason(app);
  }
  if (operation === 'staging' && app.staging?.enabled !== true) {
    return `Live staging deployment is not authorized for '${app.name}'.`;
  }
  if (operation === 'production') {
    return productionDenialReason(app, authorization);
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
      swaName: route.swaName,
      resourceGroup: route.resourceGroup,
      artifactName: route.artifactName,
      runId: route.runId,
      runAttempt: route.runAttempt,
      headSha: route.headSha,
      artifactSha: route.artifactSha,
      prNumber: route.prNumber,
      infrastructureChanged: route.infrastructureChanged,
      concurrencyKey: route.concurrencyKey,
    };
  }
  return bindings;
}

function deniedProjectBinding(operation, route) {
  return {
    authorized: false,
    operation,
    reason: route?.reason ?? 'Not authorized for this event.',
    environmentName: '',
    deployEnvironment: '',
    swaName: '',
    resourceGroup: '',
    artifactName: '',
    runId: '',
    runAttempt: '',
    headSha: '',
    artifactSha: '',
    prNumber: '',
    infrastructureChanged: false,
    concurrencyKey: '',
    credentialProfile: '',
    approvalMode: '',
  };
}

function projectOperationBinding(route, operation) {
  if (!route?.authorized) {
    return deniedProjectBinding(operation, route);
  }
  return {
    authorized: true,
    operation,
    reason: route.reason,
    environmentName: route.environmentName,
    deployEnvironment: route.deployEnvironment,
    swaName: route.swaName ?? '',
    resourceGroup: route.resourceGroup ?? '',
    artifactName: route.artifactName ?? '',
    runId: route.runId ?? '',
    runAttempt: route.runAttempt ?? '',
    headSha: route.headSha ?? '',
    artifactSha: route.artifactSha ?? '',
    prNumber: route.prNumber ?? '',
    infrastructureChanged: route.infrastructureChanged ?? false,
    concurrencyKey: route.concurrencyKey,
    credentialProfile: route.credentialProfile,
    approvalMode: route.approvalMode,
  };
}

function buildProjectBindings(config, routes) {
  const byKey = new Map(routes.map((route) => [route.key, route]));
  const operations = ['preview', 'cleanup', 'production'];
  const projectBindings = {};
  for (const app of config.applications) {
    projectBindings[app.name] = {};
    for (const operation of operations) {
      projectBindings[app.name][operation] = projectOperationBinding(
        byKey.get(routeKey(app.name, operation)),
        operation,
      );
    }
  }
  return projectBindings;
}

function buildDeploymentRoutes({ config, manifest, intents, authorization }) {
  const intentByApp = new Map(intents.map((intent) => [intent.app, intent]));
  const deployable = new Set(manifest.deployableProjects);
  const routes = [];
  for (const app of config.applications) {
    for (const operation of ENVIRONMENT_OPERATIONS) {
      routes.push(
        buildAppOperationRoute({
          app,
          operation,
          manifest,
          deployable: deployable.has(app.name),
          intent: intentByApp.get(app.name),
          authorization,
        }),
      );
    }
  }
  return routes;
}

function successResult({ result, manifest, routes, config, intents }) {
  const bindingsByOperation = buildBindings(routes);
  const projectBindings = buildProjectBindings(config, routes);
  const authorizedRoutes = routes
    .filter((route) => route.authorized)
    .map((route) => route.key);
  return {
    ...result,
    validated: true,
    eligible: authorizedRoutes.length > 0,
    event: manifest.source.event,
    sha: manifest.source.sha,
    headSha: manifest.source.headSha,
    artifactSha: manifest.source.sha,
    baseSha: manifest.source.baseSha,
    runId: manifest.workflow.runId,
    runAttempt: manifest.workflow.runAttempt,
    prNumber: manifest.source.pr?.number ?? null,
    routes,
    authorizedRoutes,
    bindingsByOperation,
    projectBindings,
    infrastructureChanged: manifest.infrastructureChanged === true,
    summary: {
      registered: routes.length,
      authorized: authorizedRoutes.length,
      skipped: routes.length - authorizedRoutes.length,
    },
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
  const inputs = validateDeploymentInputs({ manifest, context });
  if (inputs.error) {
    return fail(inputs.error);
  }
  const origin = resolveOriginContext({
    run: inputs.run,
    manifest: inputs.manifest,
    currentMainSha,
    prStateFile,
  });
  if (origin.error) {
    return fail(origin.error);
  }
  const effectiveAuthorization = origin.isPullRequest
    ? { ...authorization, prState: 'OPEN' }
    : authorization;
  let intents;
  try {
    intents = createDeploymentIntents({
      config,
      manifest: inputs.manifest,
      authorization: effectiveAuthorization,
      pr: origin.pr,
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const routes = buildDeploymentRoutes({
    config,
    manifest: inputs.manifest,
    intents,
    authorization: effectiveAuthorization,
  });
  return successResult({
    result: {
      reason: routes.some((route) => route.authorized)
        ? 'Eligible applications selected from the originating CI manifest.'
        : 'No authorized applications for this event.',
    },
    manifest: inputs.manifest,
    routes,
    config,
    intents,
  });
}

function validateCleanupEvent(event) {
  if (!isRecord(event)) {
    return { error: 'Missing trusted pull request closed event.' };
  }
  const pr = event.pull_request;
  const repository = event.repository?.full_name;
  if (repository !== EXPECTED_REPOSITORY) {
    return {
      error: 'Close event repository is not the trusted repository.',
    };
  }
  if (event.action !== 'closed' || !isRecord(pr)) {
    return { error: 'Cleanup requires a closed pull request event.' };
  }
  const prNumber = Number(pr.number);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    return {
      error: 'Close event requires a positive pull request number.',
    };
  }
  const ownershipError = validateCloseEventOwnership(pr, repository);
  if (ownershipError) {
    return { error: ownershipError };
  }
  if (
    pr.base?.ref !== 'main' ||
    pr.state !== 'closed' ||
    typeof pr.merged !== 'boolean'
  ) {
    return {
      error:
        'Close event must target main with an explicit closed state and merged result.',
    };
  }
  return { prNumber };
}

function validateCloseEventOwnership(pr, repository) {
  const headRepository = pr.head?.repo?.full_name;
  const baseRepository = pr.base?.repo?.full_name;
  if (headRepository !== repository || baseRepository !== repository) {
    return 'Close event pull request repositories are not the trusted repository.';
  }
  return null;
}

function validateLiveClosedState(livePrState, prNumber) {
  if (!isRecord(livePrState)) {
    return 'Live pull request state is required for cleanup.';
  }
  if (String(livePrState.state ?? '').toUpperCase() !== 'CLOSED') {
    return 'Pull request is not closed; cleanup refused.';
  }
  if (Number(livePrState.number) !== prNumber) {
    return 'Live pull request number does not match the close event.';
  }
  if ((livePrState.base?.ref ?? '') !== 'main') {
    return 'Pull request does not target main.';
  }
  if (
    livePrState.head?.repo?.full_name !== EXPECTED_REPOSITORY ||
    livePrState.base?.repo?.full_name !== EXPECTED_REPOSITORY
  ) {
    return 'Live pull request repositories are not the trusted repository.';
  }
  return null;
}

// Close-event cleanup never depends on CI completion or affected discovery.
export function createCleanupRoutes({ config, event, livePrState = null }) {
  const eventResult = validateCleanupEvent(event);
  if (eventResult.error) {
    return fail(eventResult.error);
  }
  if (livePrState !== null) {
    const liveError = validateLiveClosedState(
      livePrState,
      eventResult.prNumber,
    );
    if (liveError) {
      return fail(liveError);
    }
  }
  const { prNumber } = eventResult;
  const routes = config.applications.map((app) =>
    buildCleanupRoute({ app, prNumber }),
  );
  const bindings = { cleanup: {} };
  for (const route of routes) {
    if (route.authorized) {
      bindings.cleanup[route.app] = buildCleanupBinding(route, prNumber);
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
    sha: '',
    headSha: '',
    artifactSha: '',
    baseSha: '',
    runId: '',
    runAttempt: '',
    prNumber,
    routes,
    authorizedRoutes,
    bindingsByOperation: { ...emptyBindings(), ...bindings },
    projectBindings: buildProjectBindings(config, routes),
    summary: {
      registered: routes.length,
      authorized: authorizedRoutes.length,
      skipped: routes.length - authorizedRoutes.length,
    },
  };
}

function buildCleanupBinding(route, prNumber) {
  return {
    app: route.app,
    label: route.label,
    environmentName: route.environmentName,
    approvalMode: route.approvalMode,
    credentialProfile: route.credentialProfile,
    deployEnvironment: route.deployEnvironment,
    swaName: route.swaName,
    resourceGroup: route.resourceGroup,
    prNumber,
    concurrencyKey: `pr-${prNumber}`,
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
    const number = canonicalPullRequestNumber(prNumber);
    const target = getSwaOperationTarget(app, 'cleanup', {
      prNumber: number,
    });
    return {
      app: app.name,
      project: app.project,
      label: projectLabel(app.name),
      operation: 'cleanup',
      key: routeKey(app.name, 'cleanup'),
      authorized: true,
      reason: `Authorized cleanup for '${app.name}' pull request #${number}.`,
      environmentName,
      approvalMode: 'automatic',
      credentialProfile: app.credentials,
      deployEnvironment: target.deployEnvironment,
      swaName: target.swaName,
      resourceGroup: target.resourceGroup,
      prNumber: number,
      concurrencyKey: `pr-${number}`,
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
  const identityMatrix = validateIdentityMatrix(config);
  const bindings = config.applications.map((app) => ({
    app: app.name,
    environments: { ...app.environments },
    credentialProfile: app.credentials,
    resource: getSwaResource(app, 'production'),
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
    identityMatrix,
  };
}

function githubOutputValues(result) {
  const bindings = result.bindingsByOperation ?? emptyBindings();
  const projectOutputs = {};
  for (const [app, bindingsByOperation] of Object.entries(
    result.projectBindings ?? {},
  )) {
    projectOutputs[projectOutputKey(app)] = JSON.stringify(bindingsByOperation);
  }
  return {
    ...coreOutputValues(result),
    routes: JSON.stringify(result.routes ?? []),
    authorized_routes: JSON.stringify(result.authorizedRoutes ?? []),
    bindings_preview: JSON.stringify(bindings.preview ?? {}),
    bindings_staging: JSON.stringify(bindings.staging ?? {}),
    bindings_cleanup: JSON.stringify(bindings.cleanup ?? {}),
    bindings_production: JSON.stringify(bindings.production ?? {}),
    ...projectOutputs,
    infrastructure_changed: result.infrastructureChanged ? 'true' : 'false',
    summary: JSON.stringify(result.summary ?? {}),
  };
}

function writeOutput(options, result) {
  writeResultOutput(options, result, githubOutputValues(result));
  return result;
}

function githubApiConfiguration(options) {
  return {
    fetchImpl: globalThis.fetch,
    apiBase:
      options.githubApiBase ??
      process.env.DEPLOYMENT_GITHUB_API_BASE ??
      'https://api.github.com',
    token: options.githubToken ?? process.env.GITHUB_TOKEN,
  };
}

async function runCli(argv) {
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
        livePrState: options.prStateFile
          ? readJsonFile(options.prStateFile)
          : null,
      });
      break;
    }
    case 'preflight': {
      const registry = preflightEnvironmentRegistry(config);
      const environments = await validateGitHubEnvironments({
        config,
        ...githubApiConfiguration(options),
      });
      result = { ...registry, ...environments };
      break;
    }
    case 'preflight-provisioning': {
      result = await validateProvisioningEnvironment({
        config,
        ...githubApiConfiguration(options),
      });
      writeResultOutput(options, result, {
        validated: 'true',
        environment: result.environment.name,
        protection: result.environment.protection,
      });
      return result;
    }
    default:
      throw new Error(`Unknown mode: ${mode ?? '(missing)'}`);
  }
  return writeOutput(options, result);
}

runCliMain(import.meta.url, runCli);
