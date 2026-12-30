#!/usr/bin/env node
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXPECTED_REPOSITORY } from '../ci/affected-manifest.mjs';
import { parseModeArgs, runCliMain } from '../ci/cli-args.mjs';
import { formatGithubOutput } from '../ci/github-output.mjs';
import { isRecord } from '../ci/validation.mjs';
import { executePreviewCleanup } from './cleanup-executor.mjs';
import {
  canonicalPullRequestNumber,
  getApplication,
  getSwaResource,
  loadDeploymentConfig,
} from './config.mjs';
import { readDeploymentProvenance } from './deployment-provenance.mjs';
import { revalidateProjectRoute } from './revalidate-route.mjs';

export const LIFECYCLE_DECISIONS = Object.freeze({
  DEPLOY: 'deploy',
  CLEANUP_CLOSED: 'cleanup_closed',
  KEEP_ACTIVE: 'keep_active',
  NO_AZURE_MUTATION: 'no_azure_mutation',
  SKIP_SUPERSEDED: 'skip_superseded',
  SKIP_REOPENED: 'skip_reopened',
  SKIP_DISABLED: 'skip_disabled',
  FAIL_GITHUB_UNAVAILABLE: 'fail_github_unavailable',
  FAIL_INVALID_STATE: 'fail_invalid_state',
  FAIL_UNKNOWN_PROVENANCE: 'fail_unknown_provenance',
  FAIL_DEPLOYMENT_OPEN: 'fail_deployment_open',
  FAIL_AZURE_UNAVAILABLE: 'fail_azure_unavailable',
});

export const LIFECYCLE_OUTCOMES = Object.freeze({
  RUN: 'run',
  SUCCESS: 'success',
  SKIP: 'skip',
  FAIL: 'fail',
});

export const LIFECYCLE_ACTIONS = Object.freeze({
  DEPLOY: 'deploy',
  DELETE_PREVIEW: 'delete_preview',
  COMMENT_PREVIEW_URL: 'comment_preview_url',
  SUPPRESS_COMMENT: 'suppress_comment',
  DIAGNOSE: 'diagnose',
});

function decision(kind, outcome, actions, reason, recovery = null) {
  return {
    decision: kind,
    outcome,
    actions,
    reason,
    recovery,
    diagnostics: [reason, ...(recovery ? [recovery] : [])],
  };
}

function fail(kind, reason, recovery) {
  return decision(
    kind,
    LIFECYCLE_OUTCOMES.FAIL,
    [LIFECYCLE_ACTIONS.SUPPRESS_COMMENT, LIFECYCLE_ACTIONS.DIAGNOSE],
    reason,
    recovery,
  );
}

export function normalizeLivePullRequest({
  expectedRepository = EXPECTED_REPOSITORY,
  expectedBaseRef = 'main',
  prNumber,
  liveState,
  liveError,
}) {
  if (liveError) {
    const detail = String(liveError).trim().replace(/\s+/g, ' ').slice(0, 240);
    const suffix = detail ? `: ${detail}` : '.';
    return {
      status: 'unavailable',
      reason: `Live pull request state is unavailable from GitHub${suffix}`,
    };
  }
  if (!isRecord(liveState)) {
    return {
      status: 'invalid',
      reason: 'Live pull request state is missing or malformed.',
    };
  }
  const state = String(liveState.state ?? '').toLowerCase();
  const headSha = liveState.head?.sha;
  const baseRef = liveState.base?.ref;
  const headRepository = liveState.head?.repo?.full_name;
  const baseRepository = liveState.base?.repo?.full_name;
  if (
    Number(liveState.number) !== Number(prNumber) ||
    (state !== 'open' && state !== 'closed') ||
    baseRef !== expectedBaseRef ||
    headRepository !== expectedRepository ||
    baseRepository !== expectedRepository ||
    typeof headSha !== 'string' ||
    !/^[0-9a-f]{40}$/i.test(headSha)
  ) {
    return {
      status: 'invalid',
      reason: `Live pull request state does not match PR #${String(prNumber)} in '${expectedRepository}' targeting '${expectedBaseRef}'.`,
    };
  }
  return {
    status: state,
    prNumber: Number(liveState.number),
    headSha: headSha.toLowerCase(),
    baseRef,
    repository: expectedRepository,
  };
}

function failLiveUnavailable(live, context) {
  return fail(
    LIFECYCLE_DECISIONS.FAIL_GITHUB_UNAVAILABLE,
    live.reason,
    `Retry or rerun ${context} after GitHub API recovers; no deletion was attempted.`,
  );
}

function failLiveInvalid(live, context) {
  return fail(
    LIFECYCLE_DECISIONS.FAIL_INVALID_STATE,
    live.reason,
    `Inspect the live pull request ownership/base/state before retrying ${context}; no deletion was attempted.`,
  );
}

function cleanupClosedDecision(app, live, reason) {
  if (app.enabled !== true || app.cleanup?.enabled !== true) {
    return decision(
      LIFECYCLE_DECISIONS.SKIP_DISABLED,
      LIFECYCLE_OUTCOMES.SKIP,
      [LIFECYCLE_ACTIONS.DIAGNOSE],
      `Cleanup is disabled for '${app.name}'.`,
    );
  }
  return decision(
    LIFECYCLE_DECISIONS.CLEANUP_CLOSED,
    LIFECYCLE_OUTCOMES.RUN,
    [LIFECYCLE_ACTIONS.DELETE_PREVIEW, LIFECYCLE_ACTIONS.SUPPRESS_COMMENT],
    reason,
  );
}

function supersededDecision(live, binding, reason, recovery) {
  return decision(
    LIFECYCLE_DECISIONS.SKIP_SUPERSEDED,
    LIFECYCLE_OUTCOMES.SKIP,
    [LIFECYCLE_ACTIONS.SUPPRESS_COMMENT, LIFECYCLE_ACTIONS.DIAGNOSE],
    reason,
    recovery,
  );
}

function decideCleanupState({ app, live, openReason, closedReason, context }) {
  if (live.status === 'unavailable') {
    return failLiveUnavailable(live, context);
  }
  if (live.status === 'invalid') {
    return failLiveInvalid(live, context);
  }
  if (app.enabled !== true || app.cleanup?.enabled !== true) {
    return decision(
      LIFECYCLE_DECISIONS.SKIP_DISABLED,
      LIFECYCLE_OUTCOMES.SKIP,
      [LIFECYCLE_ACTIONS.DIAGNOSE],
      `Cleanup is disabled for '${app.name}'.`,
    );
  }
  if (live.status === 'open') {
    return decision(
      LIFECYCLE_DECISIONS.SKIP_REOPENED,
      LIFECYCLE_OUTCOMES.SKIP,
      [LIFECYCLE_ACTIONS.SUPPRESS_COMMENT, LIFECYCLE_ACTIONS.DIAGNOSE],
      openReason,
      'A future close event will re-authorize cleanup.',
    );
  }
  return decision(
    LIFECYCLE_DECISIONS.CLEANUP_CLOSED,
    LIFECYCLE_OUTCOMES.RUN,
    [LIFECYCLE_ACTIONS.DELETE_PREVIEW],
    closedReason,
  );
}

export function decideDeploymentAuthorization({
  app,
  binding,
  live,
  bindingStatus,
}) {
  if (bindingStatus?.status !== 'valid') {
    return fail(
      LIFECYCLE_DECISIONS.FAIL_INVALID_STATE,
      `Deployment authorization validation failed: ${bindingStatus?.reason ?? 'invalid binding.'}`,
      'Fix the trusted route/manifest mismatch and rerun the workflow.',
    );
  }
  if (live.status === 'unavailable') {
    return failLiveUnavailable(live, 'the deployment workflow');
  }
  if (live.status === 'invalid') {
    return failLiveInvalid(live, 'the deployment workflow');
  }
  if (live.status === 'closed') {
    return cleanupClosedDecision(
      app,
      live,
      `Pull request #${live.prNumber} is confirmed closed; cleanup is positively authorized for '${app.name}'.`,
    );
  }
  if (live.headSha !== binding.headSha) {
    return supersededDecision(
      live,
      binding,
      `Open pull request #${live.prNumber} head ${live.headSha} supersedes deployment head ${binding.headSha}.`,
      'No preview deletion is authorized for an open PR; wait for the newer deployment or rerun after it.',
    );
  }
  return decision(
    LIFECYCLE_DECISIONS.DEPLOY,
    LIFECYCLE_OUTCOMES.RUN,
    [LIFECYCLE_ACTIONS.DEPLOY],
    `Open pull request #${live.prNumber} matches exact deployment head ${binding.headSha}.`,
  );
}

export function decideCleanupAuthorization({
  app,
  binding,
  live,
  bindingStatus,
}) {
  if (bindingStatus?.status !== 'valid') {
    return fail(
      LIFECYCLE_DECISIONS.FAIL_INVALID_STATE,
      `Cleanup authorization validation failed: ${bindingStatus?.reason ?? 'invalid binding.'}`,
      'Fix the trusted close-event route/binding mismatch and rerun cleanup.',
    );
  }
  return decideCleanupState({
    app,
    live,
    context: 'cleanup',
    openReason: `Pull request #${live.prNumber} is open (reopened); stale cleanup is not authorized to delete the preview.`,
    closedReason: `Pull request #${live.prNumber} is confirmed closed; cleanup is positively authorized for '${app.name}'.`,
  });
}

export function decideCleanupRevalidation({ app, live }) {
  return decideCleanupState({
    app,
    live,
    context: 'cleanup',
    openReason: `Pull request #${live.prNumber} is open (reopened); deletion is not authorized.`,
    closedReason: `Pull request #${live.prNumber} remains confirmed closed; deletion is authorized.`,
  });
}

function validateBindingTarget(app, binding) {
  if (
    !Number.isInteger(Number(binding.prNumber)) ||
    Number(binding.prNumber) <= 0
  ) {
    return 'Pull request binding requires a positive canonical PR number.';
  }
  try {
    const number = canonicalPullRequestNumber(binding.prNumber);
    if (
      binding.deployEnvironment === 'production' ||
      binding.deployEnvironment !== String(number)
    ) {
      return `Preview binding must target the exact pull request environment '${number}'.`;
    }
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const expected = getSwaResource(app, 'production');
  if (
    binding.swaName !== expected.swaName ||
    binding.resourceGroup !== expected.resourceGroup
  ) {
    return `Preview binding must target '${app.name}' existing SWA resource '${expected.swaName}' / '${expected.resourceGroup}'.`;
  }
  return null;
}

function validateProvenanceForBinding(provenanceResult, app, binding) {
  if (!provenanceResult || provenanceResult.status === 'missing') {
    return { status: 'missing' };
  }
  if (provenanceResult.status !== 'valid') {
    return {
      status: 'invalid',
      reason: provenanceResult.reason ?? 'Deployment provenance is invalid.',
    };
  }
  const provenance = provenanceResult.provenance;
  const expectedTarget = getSwaResource(app, 'production');
  if (
    provenance.app !== app.name ||
    provenance.pullRequestNumber !== Number(binding.prNumber) ||
    provenance.headSha !== String(binding.headSha).toLowerCase() ||
    provenance.artifactSha !== String(binding.artifactSha).toLowerCase() ||
    provenance.runId !== String(binding.runId) ||
    provenance.target.swaName !== expectedTarget.swaName ||
    provenance.target.resourceGroup !== expectedTarget.resourceGroup
  ) {
    return {
      status: 'invalid',
      reason: 'Deployment provenance does not match the authorized binding.',
    };
  }
  return { status: 'valid', provenance };
}

function decideNoMutationReconciliation(deployOutcome) {
  const deploymentFailed = deployOutcome === 'failure';
  return decision(
    LIFECYCLE_DECISIONS.NO_AZURE_MUTATION,
    deploymentFailed ? LIFECYCLE_OUTCOMES.FAIL : LIFECYCLE_OUTCOMES.SKIP,
    [LIFECYCLE_ACTIONS.SUPPRESS_COMMENT, LIFECYCLE_ACTIONS.DIAGNOSE],
    deploymentFailed
      ? 'Deployment failed before Azure mutation; no preview deletion is needed.'
      : 'Deployment did not mutate Azure; reconciliation is a no-op.',
    deploymentFailed
      ? 'Review the deployment failure log and rerun deployment.'
      : null,
  );
}

function decideOpenReconciliation(live, binding, deployOutcome) {
  if (live.headSha !== binding.headSha) {
    return supersededDecision(
      live,
      binding,
      `Open pull request #${live.prNumber} head ${live.headSha} supersedes deployed head ${binding.headSha}; stale preview URL suppressed and no open-PR deletion authorized.`,
      'Let the newer deployment replace the preview or close the PR to authorize cleanup.',
    );
  }
  if (deployOutcome === 'success') {
    return decision(
      LIFECYCLE_DECISIONS.KEEP_ACTIVE,
      LIFECYCLE_OUTCOMES.SUCCESS,
      [LIFECYCLE_ACTIONS.COMMENT_PREVIEW_URL],
      `Deployment completed for open PR #${live.prNumber} at exact head ${binding.headSha}.`,
    );
  }
  if (deployOutcome === 'failure' || deployOutcome === 'cancelled') {
    return fail(
      LIFECYCLE_DECISIONS.FAIL_DEPLOYMENT_OPEN,
      `Deployment outcome '${deployOutcome}' may have partially modified preview for open PR #${live.prNumber}; no open-PR deletion authorized.`,
      'Rerun the deployment to replace the partial preview, or close the PR to authorize cleanup.',
    );
  }
  return fail(
    LIFECYCLE_DECISIONS.FAIL_UNKNOWN_PROVENANCE,
    `Deployment provenance shows Azure mutation but deploy outcome '${deployOutcome}' is unknown; no deletion authorized.`,
    'Inspect deployment logs and rerun reconciliation or cleanup explicitly.',
  );
}

export function decidePostDeploymentReconciliation({
  app,
  binding,
  live,
  provenanceResult,
  deployOutcome,
  authorizationDecision,
}) {
  if (
    authorizationDecision !== LIFECYCLE_DECISIONS.DEPLOY &&
    authorizationDecision !== LIFECYCLE_DECISIONS.CLEANUP_CLOSED
  ) {
    return decision(
      LIFECYCLE_DECISIONS.NO_AZURE_MUTATION,
      LIFECYCLE_OUTCOMES.SKIP,
      [LIFECYCLE_ACTIONS.SUPPRESS_COMMENT, LIFECYCLE_ACTIONS.DIAGNOSE],
      `Deployment was not authorized (${authorizationDecision || 'missing decision'}); reconciliation performed no destructive action.`,
    );
  }
  const targetError = validateBindingTarget(app, binding);
  if (targetError) {
    return fail(
      LIFECYCLE_DECISIONS.FAIL_INVALID_STATE,
      targetError,
      'Inspect the trusted preview route binding; no deletion was authorized.',
    );
  }
  const provenance = validateProvenanceForBinding(
    provenanceResult,
    app,
    binding,
  );
  if (provenance.status === 'invalid') {
    return fail(
      LIFECYCLE_DECISIONS.FAIL_UNKNOWN_PROVENANCE,
      provenance.reason,
      'Inspect deployment logs/provenance; deletion is not authorized with unverified provenance.',
    );
  }
  if (
    provenance.status === 'missing' ||
    !provenance.provenance.mutationAttempted
  ) {
    return decideNoMutationReconciliation(deployOutcome);
  }
  if (live.status === 'unavailable') {
    return failLiveUnavailable(live, 'reconciliation');
  }
  if (live.status === 'invalid') {
    return failLiveInvalid(live, 'reconciliation');
  }
  if (live.status === 'closed') {
    return cleanupClosedDecision(
      app,
      live,
      `Pull request #${live.prNumber} closed after deployment mutated preview; deletion is positively authorized.`,
    );
  }
  return decideOpenReconciliation(live, binding, deployOutcome);
}

export function executeLifecycleDelete({
  config,
  appName,
  prNumber,
  decisionResult,
  runAz,
}) {
  if (
    decisionResult.decision !== LIFECYCLE_DECISIONS.CLEANUP_CLOSED ||
    !decisionResult.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW)
  ) {
    return {
      status: 'skipped',
      deleted: false,
      reason: `No authorized deletion for decision '${decisionResult.decision}'.`,
    };
  }
  try {
    const result = executePreviewCleanup({ config, appName, prNumber, runAz });
    return {
      executionStatus: 'completed',
      cleanupStatus: result.status,
      deleted: result.deleted,
      reason: result.reason,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const providerFailure = /Azure preview cleanup failed/.test(message);
    return {
      executionStatus: providerFailure ? 'azure_unavailable' : 'failed',
      deleted: false,
      reason: message,
      recovery:
        'Inspect Azure authorization/provider state and rerun cleanup; missing resources remain idempotent.',
    };
  }
}

function parseBinding(raw) {
  const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!isRecord(value)) {
    throw new Error('Binding must be a JSON object.');
  }
  return value;
}

function readLiveState({ liveStateFile, liveStateErrorFile }) {
  let error = null;
  if (liveStateErrorFile) {
    try {
      const text = readFileSync(liveStateErrorFile, 'utf8').trim();
      if (text.length > 0) {
        error = text;
      }
    } catch {
      error = null;
    }
  }
  let state = null;
  if (!error && liveStateFile) {
    try {
      state = JSON.parse(readFileSync(liveStateFile, 'utf8'));
    } catch (readError) {
      error = `Live pull request payload could not be parsed: ${readError instanceof Error ? readError.message : String(readError)}`;
    }
  }
  return { state, error };
}

function readJsonForValidation(path, label) {
  try {
    return { status: 'valid', value: JSON.parse(readFileSync(path, 'utf8')) };
  } catch (error) {
    return {
      status: 'invalid',
      reason: `${label} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function validateDeploymentBinding({
  config,
  options,
  binding,
  context,
  manifest,
}) {
  const manifestPath = options.manifest;
  if (!manifestPath) {
    return { status: 'invalid', reason: 'Manifest is required.' };
  }
  let manifestValue = manifest;
  if (!manifestValue) {
    const manifestRead = readJsonForValidation(manifestPath, 'Manifest');
    if (manifestRead.status !== 'valid') {
      return manifestRead;
    }
    manifestValue = manifestRead.value;
  }
  let contextValue = context;
  if (!contextValue) {
    const contextRead = readJsonForValidation(
      options.contextFile,
      'Workflow context',
    );
    if (contextRead.status !== 'valid') {
      return contextRead;
    }
    contextValue = contextRead.value;
  }
  if (!isRecord(manifestValue) || !isRecord(manifestValue.source?.pr)) {
    return {
      status: 'invalid',
      reason: 'Manifest has no pull request context.',
    };
  }
  const dir = mkdtempSync(join(tmpdir(), 'preview-lifecycle-'));
  const prStateFile = join(dir, 'pr.json');
  try {
    writeFileSync(
      prStateFile,
      JSON.stringify({
        number: manifestValue.source.pr.number,
        state: 'OPEN',
        base: { ref: 'main' },
        head: { sha: manifestValue.source.headSha },
      }),
    );
    revalidateProjectRoute({
      config,
      mode: 'route',
      context: contextValue,
      manifest: manifestValue,
      options: {
        app: options.app,
        operation: 'preview',
        binding,
        prStateFile,
      },
    });
    return { status: 'valid' };
  } catch (error) {
    return {
      status: 'invalid',
      reason: error instanceof Error ? error.message : String(error),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function validateCleanupBinding({ config, options, binding, context }) {
  let contextValue = context;
  if (!contextValue) {
    try {
      contextValue = JSON.parse(readFileSync(options.contextFile, 'utf8'));
    } catch (error) {
      return {
        status: 'invalid',
        reason: `Close event could not be read: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  if (!isRecord(contextValue) || !isRecord(contextValue.pull_request)) {
    return { status: 'invalid', reason: 'Close event is malformed.' };
  }
  const liveClosed = {
    number: Number(contextValue.pull_request.number),
    state: 'closed',
    base: {
      ref: 'main',
      repo: { full_name: EXPECTED_REPOSITORY },
    },
    head: { repo: { full_name: EXPECTED_REPOSITORY } },
  };
  try {
    revalidateProjectRoute({
      config,
      mode: 'cleanup',
      context: contextValue,
      livePrState: liveClosed,
      options: {
        app: options.app,
        operation: 'cleanup',
        binding,
      },
    });
    return { status: 'valid' };
  } catch (error) {
    return {
      status: 'invalid',
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function writeDecision(options, result) {
  const outputs = {
    decision: result.decision,
    outcome: result.outcome,
    actions: JSON.stringify(result.actions),
    reason: result.reason,
    recovery: result.recovery ?? '',
    diagnostics: JSON.stringify(result.diagnostics),
  };
  if (options.githubOutput) {
    appendFileSync(options.githubOutput, formatGithubOutput(outputs));
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.outcome === LIFECYCLE_OUTCOMES.FAIL) {
    process.exitCode = 1;
  }
}

function runCli(argv) {
  const { mode, options } = parseModeArgs(argv);
  const config = loadDeploymentConfig(options.workspaceRoot ?? process.cwd());
  const app = getApplication(config, options.app);
  const binding = parseBinding(options.binding);
  const liveInput = readLiveState(options);
  const live = normalizeLivePullRequest({
    prNumber: options.prNumber ?? binding.prNumber,
    liveState: liveInput.state,
    liveError: liveInput.error,
  });
  let result;
  if (mode === 'authorize-deploy') {
    const bindingStatus = validateDeploymentBinding({
      config,
      options,
      binding,
      context: options.contextFile
        ? JSON.parse(readFileSync(options.contextFile, 'utf8'))
        : undefined,
      manifest: options.manifest
        ? JSON.parse(readFileSync(options.manifest, 'utf8'))
        : undefined,
    });
    result = decideDeploymentAuthorization({
      app,
      binding,
      live,
      bindingStatus,
    });
  } else if (mode === 'cleanup-plan') {
    const bindingStatus = validateCleanupBinding({
      config,
      options,
      binding,
      context: options.contextFile
        ? JSON.parse(readFileSync(options.contextFile, 'utf8'))
        : undefined,
    });
    result = decideCleanupAuthorization({
      app,
      binding,
      live,
      bindingStatus,
    });
  } else if (mode === 'cleanup-recheck') {
    result = decideCleanupRevalidation({ app, live });
  } else if (mode === 'reconcile') {
    const provenanceResult = readDeploymentProvenance(options.provenanceFile);
    result = decidePostDeploymentReconciliation({
      app,
      binding,
      live,
      provenanceResult,
      deployOutcome: options.deployOutcome ?? 'unknown',
      authorizationDecision: options.authorizationDecision,
    });
  } else {
    throw new Error(`Unknown preview lifecycle mode: ${String(mode)}`);
  }
  writeDecision(options, result);
}

runCliMain(import.meta.url, runCli);
