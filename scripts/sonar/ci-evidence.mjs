#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SonarApiClient } from './ci-api.mjs';
import {
  ExitInvalid,
  ExitSuccess,
  ExitUnavailable,
  StatusBlocked,
  StatusGateFailed,
  StatusInvalid,
  StatusPassed,
  StatusUnavailable,
  exitCodeForStatus,
  loadCiConfig,
  normalizeFindings,
  normalizeGateStatus,
  normalizeSha,
  parseReportTask,
  redactSecrets,
  scannerContextValue,
  statusRank,
  validateCoverageSummary,
  validateScannerMetadata,
  validateTaskTarget,
} from './ci-contract.mjs';

export const CI_EVIDENCE_CONTRACT = 'sonar-ci-evidence';
export const CI_EVIDENCE_SCHEMA_VERSION = 1;

const repositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const defaultSleep = (delayMs) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, delayMs));
const ACTIVE_TASK_STATUSES = new Set(['PENDING', 'IN_PROGRESS', 'QUEUED']);
const CoverageSummaryPath = 'coverage/sonar/coverage-summary.json';

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function runGit(repoRoot, args) {
  const result = spawnSync(
    'git',
    ['--no-replace-objects', '-C', repoRoot, ...args],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: '/usr/local/bin:/usr/bin:/bin',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_OPTIONAL_LOCKS: '0',
      },
    },
  );
  if (result.error) {
    throw new Error(`git ${args.join(' ')}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim()}`,
    );
  }
  return result.stdout;
}

export function verifyCiGitProvenance(repoRoot, { headSha, baseSha }) {
  const actualHead = runGit(repoRoot, ['rev-parse', '--verify', 'HEAD'])
    .trim()
    .toLowerCase();
  if (actualHead !== headSha) {
    throw new Error(
      `checkout HEAD ${actualHead} does not match expected candidate ${headSha}`,
    );
  }
  runGit(repoRoot, ['cat-file', '-e', `${baseSha}^{commit}`]);
  const trackedChanges = runGit(repoRoot, [
    'status',
    '--porcelain=v1',
    '--untracked-files=no',
  ]).trim();
  if (trackedChanges) {
    throw new Error(
      'working tree has tracked modifications during CI analysis',
    );
  }
  return { headSha: actualHead, baseSha };
}

function createBaseEvidence(config, options, now) {
  return {
    schemaVersion: CI_EVIDENCE_SCHEMA_VERSION,
    contract: CI_EVIDENCE_CONTRACT,
    status: StatusPassed,
    exitCode: ExitSuccess,
    generatedAt: now().toISOString(),
    repository: String(options.repository ?? ''),
    event: String(options.event ?? ''),
    provenance: {
      runId: Number(options.runId) || null,
      runAttempt: Number(options.runAttempt) || null,
      ref: String(options.ref ?? ''),
      headSha: String(options.headSha ?? '')
        .trim()
        .toLowerCase(),
      baseSha: String(options.baseSha ?? '')
        .trim()
        .toLowerCase(),
      baseRef: String(options.baseRef ?? ''),
      headRef: String(options.headRef ?? ''),
      prNumber: options.prNumber ? Number(options.prNumber) : null,
      headRepo: String(options.headRepo ?? ''),
    },
    project: {
      key: config?.projectKey ?? '',
      organization: config?.organization ?? '',
      hostUrl: config?.hostUrl ?? '',
    },
    scope: { coverage: 'unavailable', reports: [] },
    task: null,
    analysis: null,
    gate: { status: 'not-evaluated', rawStatus: '', conditions: [] },
    findingsStatus: 'not-evaluated',
    findingsTotal: 0,
    findings: [],
    diagnostics: [],
  };
}

function addDiagnostic(evidence, severity, code, message, token) {
  if (evidence.diagnostics.length < 100) {
    evidence.diagnostics.push({
      code,
      severity,
      message: redactSecrets(message, token),
    });
  }
}

function addFailure(
  evidence,
  status,
  code,
  message,
  token,
  severity = 'error',
) {
  if (statusRank(status) < statusRank(evidence.status)) {
    evidence.status = status;
  }
  evidence.exitCode = exitCodeForStatus(evidence.status);
  addDiagnostic(evidence, severity, code, message, token);
}

function createCiContext(options = {}) {
  const cleanToken = String(
    options.token ?? process.env.SONAR_TOKEN ?? '',
  ).trim();
  const now = options.now ?? (() => new Date());
  const evidence = createBaseEvidence(options.config, options, now);
  return {
    options,
    cleanToken,
    evidence,
    config: options.config ?? null,
    root: null,
    metadata: null,
    api: null,
    analysisId: '',
    task: null,
    sleep: options.sleep ?? defaultSleep,
    now,
    fail(status, code, message, severity = 'error') {
      addFailure(evidence, status, code, message, cleanToken, severity);
      return evidence;
    },
    finalize() {
      evidence.exitCode = exitCodeForStatus(evidence.status);
      return evidence;
    },
  };
}

function isAuthenticationError(error) {
  return error?.authentication === true;
}

function failCiApi(ctx, operation, error, fallbackCode = 'api-unavailable') {
  const message = `${operation}: ${errorMessage(error)}`;
  if (isAuthenticationError(error)) {
    return ctx.fail(StatusBlocked, 'auth-rejected', message);
  }
  return ctx.fail(StatusUnavailable, fallbackCode, message);
}

function initializeCiContext(ctx) {
  try {
    ctx.root = resolve(ctx.options.repoRoot ?? process.cwd());
  } catch {
    return ctx.fail(
      StatusInvalid,
      'repo-root-invalid',
      'Repository root is invalid.',
    );
  }
  try {
    ctx.config = ctx.options.config ?? loadCiConfig(ctx.root);
    ctx.evidence.project = {
      key: ctx.config.projectKey,
      organization: ctx.config.organization,
      hostUrl: ctx.config.hostUrl,
    };
  } catch (error) {
    return ctx.fail(StatusInvalid, 'config-invalid', errorMessage(error));
  }
  return null;
}

function pullRequestErrors(options) {
  const errors = [];
  const prNumber = Number(options.prNumber);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    errors.push('pull_request provenance requires a positive prNumber');
  } else if (String(options.ref) !== `refs/pull/${prNumber}/merge`) {
    errors.push('pull_request ref must be refs/pull/<number>/merge');
  }
  return errors;
}

function pushErrors(options) {
  const errors = [];
  if (options.prNumber) {
    errors.push('push provenance must not include prNumber');
  }
  if (
    String(options.ref ?? '') &&
    !String(options.ref ?? '').startsWith('refs/heads/')
  ) {
    errors.push('push ref must be a branch ref');
  }
  return errors;
}

function validateProvenance(evidence, options) {
  const event = String(options.event ?? '');
  const head = normalizeSha(options.headSha);
  const base = normalizeSha(options.baseSha);
  const errors = [];
  if (!repositoryPattern.test(String(options.repository ?? ''))) {
    errors.push('repository must be owner/name');
  }
  if (
    !Number.isInteger(Number(options.runId)) ||
    Number(options.runId) <= 0 ||
    !Number.isInteger(Number(options.runAttempt)) ||
    Number(options.runAttempt) <= 0
  ) {
    errors.push('runId and runAttempt must be positive integers');
  }
  if (event !== 'push' && event !== 'pull_request') {
    errors.push('event must be push or pull_request');
  } else if (event === 'pull_request') {
    errors.push(...pullRequestErrors(options));
  } else {
    errors.push(...pushErrors(options));
  }
  for (const [value, message] of [
    [options.ref, 'ref is required'],
    [options.baseRef, 'baseRef is required'],
    [options.headRef, 'headRef is required'],
  ]) {
    if (!String(value ?? '').trim()) {
      errors.push(message);
    }
  }
  if (!head.valid || !base.valid) {
    errors.push('headSha and baseSha must be 40-character commit SHAs');
  }
  if (errors.length > 0) {
    throw new Error(errors.join('; '));
  }
  evidence.provenance.headSha = head.value;
  evidence.provenance.baseSha = base.value;
  evidence.provenance.prNumber =
    event === 'pull_request' ? Number(options.prNumber) : null;
}

function validateCiProvenancePhase(ctx) {
  try {
    validateProvenance(ctx.evidence, ctx.options);
    return null;
  } catch (error) {
    return ctx.fail(StatusInvalid, 'provenance-invalid', errorMessage(error));
  }
}

function validateCiEligibilityPhase(ctx) {
  const { event, repository, baseRef, headRepo } = ctx.options;
  if (event === 'pull_request') {
    if (String(headRepo ?? '') !== String(repository ?? '')) {
      return ctx.fail(
        StatusBlocked,
        'fork-unsupported',
        'Fork pull request analysis is deferred; only trusted same-repository pull requests are supported.',
      );
    }
    if (baseRef !== 'main') {
      return ctx.fail(
        StatusBlocked,
        'stack-base-unsupported',
        `Stacked pull request base ${JSON.stringify(baseRef)} is explicitly deferred until retargeted to main; no analysis target was faked.`,
      );
    }
  } else if (baseRef !== 'main') {
    return ctx.fail(
      StatusBlocked,
      'non-main-push-unsupported',
      `Push analysis is prepared for main only; ${JSON.stringify(baseRef)} is not supported.`,
    );
  }
  return null;
}

function validateCiTokenPhase(ctx) {
  if (ctx.cleanToken) {
    return null;
  }
  return ctx.fail(
    StatusBlocked,
    'auth-missing',
    'SONAR_TOKEN was not provided by the CI authentication step.',
  );
}

function loadCoveragePhase(ctx) {
  let coverage;
  try {
    if (ctx.options.coverageSummary) {
      coverage = ctx.options.coverageSummary;
    } else {
      coverage = JSON.parse(
        readFileSync(resolve(ctx.root, CoverageSummaryPath), 'utf8'),
      );
    }
    validateCoverageSummary(coverage, ctx.config);
  } catch (error) {
    return ctx.fail(
      StatusUnavailable,
      'coverage-unavailable',
      `Fresh full-scope coverage evidence is required; ${errorMessage(error)}`,
    );
  }
  ctx.evidence.scope = {
    coverage: 'full',
    reports: coverage.reports,
  };
  return null;
}

async function verifyGitPhase(ctx) {
  const provenance = {
    headSha: ctx.evidence.provenance.headSha,
    baseSha: ctx.evidence.provenance.baseSha,
  };
  try {
    if (ctx.options.verifyGit) {
      await ctx.options.verifyGit(ctx.root, provenance);
    } else {
      verifyCiGitProvenance(ctx.root, provenance);
    }
    return null;
  } catch (error) {
    return ctx.fail(
      StatusUnavailable,
      'git-provenance',
      `Git provenance validation failed: ${errorMessage(error)}`,
    );
  }
}

function loadMetadataPhase(ctx) {
  try {
    ctx.metadata = parseReportTask(
      readFileSync(ctx.options.metadataPath, 'utf8'),
    );
    validateScannerMetadata(ctx.metadata, ctx.config, {
      event: ctx.options.event,
      baseRef: ctx.options.baseRef,
      headRef: ctx.options.headRef,
      prNumber: ctx.options.prNumber,
    });
    return null;
  } catch (error) {
    return ctx.fail(
      StatusUnavailable,
      'scanner-metadata-invalid',
      `Scanner metadata validation failed: ${errorMessage(error)}`,
    );
  }
}

function prepareCiApiPhase(ctx) {
  try {
    ctx.api =
      ctx.options.api ??
      new SonarApiClient({
        baseUrl: ctx.config.hostUrl,
        organization: ctx.config.organization,
        projectKey: ctx.config.projectKey,
        token: ctx.cleanToken,
        fetchImpl: ctx.options.fetchImpl,
        maxAttempts: ctx.options.apiMaxAttempts,
        baseDelayMs: ctx.options.apiBaseDelayMs,
        maxDelayMs: ctx.options.apiMaxDelayMs,
        requestTimeoutMs: ctx.options.apiRequestTimeoutMs,
        sleep: ctx.sleep,
        maxPages: ctx.options.apiMaxPages,
        pageSize: ctx.options.apiPageSize,
      });
    return null;
  } catch (error) {
    return ctx.fail(
      StatusInvalid,
      'api-config-invalid',
      `Sonar API client configuration is invalid: ${errorMessage(error)}`,
    );
  }
}

function taskEvidence(taskId, task) {
  return {
    id: task?.id || taskId,
    status: task?.status || '',
    analysisId: task?.analysisId || '',
  };
}

function terminalTaskOutcome(taskId, task) {
  const status = String(task.status ?? '')
    .trim()
    .toUpperCase();
  if (status === 'SUCCESS') {
    const analysisId = String(task.analysisId ?? '').trim();
    if (!analysisId) {
      throw Object.assign(
        new Error(
          `Compute Engine task ${taskId} succeeded without an analysis id`,
        ),
        { task: taskEvidence(taskId, task) },
      );
    }
    if (task.errorMessage) {
      throw Object.assign(
        new Error(
          `Compute Engine task ${taskId} returned unexpected error: ${task.errorMessage}`,
        ),
        { task: taskEvidence(taskId, task) },
      );
    }
    return { task, analysisId };
  }
  throw Object.assign(
    new Error(
      status === 'FAILED' || status === 'CANCELED'
        ? `Compute Engine task ${taskId} ended ${status}: ${task.errorMessage || 'no error message provided'}`
        : `Compute Engine task ${taskId} has unknown status ${JSON.stringify(task.status)}`,
    ),
    { task: taskEvidence(taskId, task) },
  );
}

function taskFailure(message, taskId, task) {
  return Object.assign(new Error(message), {
    task: task ? taskEvidence(taskId, task) : null,
  });
}

function taskTimeoutError(taskId, task) {
  return Object.assign(new Error('task-timeout'), {
    code: 'task-timeout',
    task: task ? taskEvidence(taskId, task) : null,
  });
}

function positiveOption(value, fallback) {
  const number = Number(value);
  return number > 0 ? number : fallback;
}

function positiveIntegerOption(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

async function fetchTask(api, taskId) {
  try {
    return await api.getTask(taskId);
  } catch (error) {
    if (isAuthenticationError(error)) {
      throw Object.assign(error, { authentication: true });
    }
    throw new Error(
      `get Compute Engine task ${taskId}: ${errorMessage(error)}`,
    );
  }
}

function validatePolledTask(task, taskId, projectKey) {
  if (task.id && task.id !== taskId) {
    throw taskFailure(
      `Compute Engine task id ${JSON.stringify(task.id)} does not match submitted task ${JSON.stringify(taskId)}`,
      taskId,
      task,
    );
  }
  if (task.componentKey !== projectKey) {
    throw taskFailure(
      `Compute Engine task project ${JSON.stringify(task.componentKey)} does not match ${JSON.stringify(projectKey)}`,
      taskId,
      task,
    );
  }
}

async function waitForExactTask(ctx, taskId) {
  const timeout = positiveOption(ctx.options.timeoutMs, 5 * 60 * 1000);
  const attempts = positiveIntegerOption(ctx.options.maxAttempts, 100);
  const interval = positiveOption(ctx.options.pollIntervalMs, 3000);
  const deadline = Date.now() + timeout;
  let lastTask = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0 && Date.now() >= deadline) {
      throw taskTimeoutError(taskId, lastTask);
    }
    const task = await fetchTask(ctx.api, taskId);
    lastTask = task;
    validatePolledTask(task, taskId, ctx.config.projectKey);
    const status = String(task.status ?? '')
      .trim()
      .toUpperCase();
    if (!ACTIVE_TASK_STATUSES.has(status)) {
      return terminalTaskOutcome(taskId, task);
    }
    if (attempt === attempts - 1) {
      throw taskFailure(
        `Compute Engine task ${taskId} remained ${status} after ${attempts} attempts`,
        taskId,
        task,
      );
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw taskTimeoutError(taskId, task);
    }
    await ctx.sleep(Math.min(interval, remaining));
  }
  throw taskTimeoutError(taskId, lastTask);
}

async function verifyCiTaskPhase(ctx) {
  try {
    const outcome = await waitForExactTask(ctx, ctx.metadata.ceTaskId);
    validateTaskTarget(outcome.task, {
      taskId: ctx.metadata.ceTaskId,
      config: ctx.config,
      event: ctx.options.event,
      baseRef: ctx.options.baseRef,
      prNumber: ctx.options.prNumber,
    });
    ctx.task = outcome.task;
    ctx.analysisId = outcome.analysisId;
    ctx.evidence.task = {
      id: outcome.task.id || ctx.metadata.ceTaskId,
      status: 'SUCCESS',
      analysisId: outcome.analysisId,
    };
    return null;
  } catch (error) {
    if (error?.task) {
      ctx.evidence.task = error.task;
    }
    if (error?.authentication || isAuthenticationError(error)) {
      return ctx.fail(StatusBlocked, 'auth-rejected', errorMessage(error));
    }
    const code =
      error?.code === 'task-timeout' ? 'task-timeout' : 'task-failed';
    return ctx.fail(StatusUnavailable, code, errorMessage(error));
  }
}

async function latestBranchAnalysis(api, config, branch) {
  if (typeof api.getLatestBranchAnalysis === 'function') {
    return api.getLatestBranchAnalysis(
      branch,
      config.organization,
      config.projectKey,
    );
  }
  const analyses = await api.searchAnalyses({
    organization: config.organization,
    projectKey: config.projectKey,
    branch,
  });
  if (!Array.isArray(analyses) || analyses.length === 0) {
    return null;
  }
  return analyses[0];
}

function verifyRevisionContext(ctx) {
  let revision = '';
  try {
    revision = scannerContextValue(
      ctx.task.scannerContext,
      'sonar.scm.revision',
    );
    if (ctx.options.event === 'pull_request') {
      const contextPr = scannerContextValue(
        ctx.task.scannerContext,
        'sonar.pullrequest.key',
      );
      if (contextPr && contextPr !== String(ctx.options.prNumber)) {
        throw new Error(
          `scanner context pull request ${JSON.stringify(contextPr)} does not match ${JSON.stringify(String(ctx.options.prNumber))}`,
        );
      }
      const contextBase = scannerContextValue(
        ctx.task.scannerContext,
        'sonar.pullrequest.base',
      );
      if (contextBase && contextBase !== ctx.options.baseRef) {
        throw new Error(
          `scanner context pull request base ${JSON.stringify(contextBase)} does not match ${JSON.stringify(ctx.options.baseRef)}`,
        );
      }
    }
  } catch (error) {
    throw Object.assign(new Error(errorMessage(error)), {
      code: 'scanner-context-invalid',
    });
  }
  const headSha = ctx.evidence.provenance.headSha;
  if (revision) {
    const normalized = normalizeSha(revision);
    if (!normalized.valid) {
      throw Object.assign(
        new Error(
          `scanner context revision ${JSON.stringify(revision)} is invalid`,
        ),
        { code: 'revision-invalid' },
      );
    }
    if (normalized.value !== headSha) {
      throw Object.assign(
        new Error(
          `scanner context revision ${normalized.value} does not match candidate ${headSha}`,
        ),
        { code: 'pr-revision-mismatch' },
      );
    }
  } else if (ctx.options.event === 'pull_request') {
    throw Object.assign(
      new Error(
        'scanner context does not provide exact PR revision evidence; refusing to fabricate attribution from branch APIs',
      ),
      { code: 'pr-revision-unavailable' },
    );
  }
}

async function verifyPullRequestEvidence(ctx) {
  let pullRequest;
  try {
    pullRequest = await ctx.api.getPullRequest({
      organization: ctx.config.organization,
      projectKey: ctx.config.projectKey,
      prNumber: ctx.options.prNumber,
    });
  } catch (error) {
    if (isAuthenticationError(error)) {
      throw Object.assign(new Error(errorMessage(error)), {
        authentication: true,
      });
    }
    throw Object.assign(
      new Error(`pull request evidence: ${errorMessage(error)}`),
      {
        code: 'pr-evidence-unavailable',
      },
    );
  }
  if (!pullRequest) {
    throw Object.assign(
      new Error(
        `Sonar pull request evidence was not found for PR ${ctx.options.prNumber}`,
      ),
      { code: 'pr-evidence-unavailable' },
    );
  }
  const revision = normalizeSha(pullRequest.commitSha);
  if (!revision.valid) {
    throw Object.assign(
      new Error('Sonar pull request evidence has no valid commit revision'),
      { code: 'pr-revision-unavailable' },
    );
  }
  if (revision.value !== ctx.evidence.provenance.headSha) {
    throw Object.assign(
      new Error(
        `Sonar pull request commit ${revision.value} does not match candidate ${ctx.evidence.provenance.headSha} (stale or superseded analysis)`,
      ),
      { code: 'pr-revision-mismatch' },
    );
  }
  if (pullRequest.target && pullRequest.target !== ctx.options.baseRef) {
    throw Object.assign(
      new Error(
        `Sonar pull request target ${JSON.stringify(pullRequest.target)} does not match ${JSON.stringify(ctx.options.baseRef)}`,
      ),
      { code: 'pr-base-mismatch' },
    );
  }
}

async function verifyPushAnalysisEvidence(ctx) {
  const latest = await latestBranchAnalysis(
    ctx.api,
    ctx.config,
    ctx.options.baseRef,
  );
  if (!latest) {
    throw Object.assign(
      new Error(
        `No branch analysis found for ${ctx.options.baseRef}; exact attribution cannot be verified`,
      ),
      { code: 'analysis-attribution' },
    );
  }
  if (latest.key !== ctx.analysisId) {
    throw Object.assign(
      new Error(
        `latest branch analysis ${JSON.stringify(latest.key)} does not match submitted analysis ${JSON.stringify(ctx.analysisId)} (stale or racing analysis rejected)`,
      ),
      { code: 'analysis-attribution' },
    );
  }
  const revision = normalizeSha(latest.revision);
  if (!revision.valid || revision.value !== ctx.evidence.provenance.headSha) {
    throw Object.assign(
      new Error(
        `analysis ${ctx.analysisId} revision ${JSON.stringify(latest.revision)} does not match candidate commit ${ctx.evidence.provenance.headSha}`,
      ),
      { code: 'analysis-attribution' },
    );
  }
}

async function verifyCiAnalysisPhase(ctx) {
  try {
    verifyRevisionContext(ctx);
    if (ctx.options.event === 'pull_request') {
      await verifyPullRequestEvidence(ctx);
    } else {
      await verifyPushAnalysisEvidence(ctx);
    }
    ctx.evidence.analysis = {
      id: ctx.analysisId,
      revision: ctx.evidence.provenance.headSha,
    };
    if (ctx.evidence.task) {
      ctx.evidence.task.revision = ctx.evidence.provenance.headSha;
    }
    return null;
  } catch (error) {
    if (error?.authentication || isAuthenticationError(error)) {
      return ctx.fail(StatusBlocked, 'auth-rejected', errorMessage(error));
    }
    return ctx.fail(
      StatusUnavailable,
      error?.code ?? 'analysis-attribution',
      errorMessage(error),
    );
  }
}

function gateConditions(gate) {
  return Array.isArray(gate?.conditions) ? gate.conditions : [];
}

async function verifyCiGatePhase(ctx) {
  let rawGate;
  try {
    rawGate = await ctx.api.getGate({
      organization: ctx.config.organization,
      projectKey: ctx.config.projectKey,
      analysisId: ctx.analysisId,
    });
  } catch (error) {
    return failCiApi(ctx, 'gate-evidence', error, 'gate-evidence');
  }
  const rawStatus = String(rawGate?.rawStatus ?? rawGate?.status ?? '').trim();
  let normalized;
  try {
    normalized = normalizeGateStatus(rawStatus);
  } catch {
    ctx.evidence.gate = {
      status: 'unknown',
      rawStatus,
      conditions: gateConditions(rawGate),
    };
    return ctx.fail(
      StatusUnavailable,
      'gate-status-unknown',
      'Quality gate status is unknown or unavailable; no success is claimed.',
    );
  }
  ctx.evidence.gate = {
    status: normalized,
    rawStatus,
    conditions: gateConditions(rawGate),
  };
  if (normalized === 'failed' || normalized === 'warning') {
    addFailure(
      ctx.evidence,
      StatusGateFailed,
      'gate-failed',
      `Quality gate status ${rawStatus} is not passing for exact analysis ${ctx.analysisId}.`,
      ctx.cleanToken,
    );
  }
  return null;
}

async function revalidateFindingTarget(ctx, target) {
  if (ctx.options.verifyGit) {
    await ctx.options.verifyGit(ctx.root, {
      headSha: ctx.evidence.provenance.headSha,
      baseSha: ctx.evidence.provenance.baseSha,
    });
  } else {
    verifyCiGitProvenance(ctx.root, {
      headSha: ctx.evidence.provenance.headSha,
      baseSha: ctx.evidence.provenance.baseSha,
    });
  }
  const task = await ctx.api.getTask(ctx.metadata.ceTaskId);
  if (
    String(task.status ?? '')
      .trim()
      .toUpperCase() !== 'SUCCESS' ||
    task.analysisId !== ctx.analysisId
  ) {
    throw new Error(
      `submitted task ${ctx.metadata.ceTaskId} no longer matches analysis ${ctx.analysisId} after findings retrieval`,
    );
  }
  validateTaskTarget(task, {
    taskId: ctx.metadata.ceTaskId,
    config: ctx.config,
    event: ctx.options.event,
    baseRef: ctx.options.baseRef,
    prNumber: ctx.options.prNumber,
  });
  verifyRevisionContext({ ...ctx, task });
  if (ctx.options.event === 'pull_request') {
    await verifyPullRequestEvidence(ctx);
  } else {
    await verifyPushAnalysisEvidence(ctx);
  }
  return target;
}

async function verifyCiFindingsPhase(ctx) {
  ctx.evidence.findingsStatus = 'unavailable';
  const target =
    ctx.options.event === 'pull_request'
      ? { pullRequest: Number(ctx.options.prNumber) }
      : { branch: ctx.options.baseRef };
  let issues;
  try {
    issues = await ctx.api.searchIssues(target, {
      organization: ctx.config.organization,
      projectKey: ctx.config.projectKey,
    });
  } catch (error) {
    const message = errorMessage(error);
    if (isAuthenticationError(error)) {
      return ctx.fail(StatusBlocked, 'auth-rejected', message);
    }
    return ctx.fail(
      StatusUnavailable,
      'findings-evidence',
      `findings-evidence: ${message}`,
    );
  }
  let findings;
  try {
    findings = normalizeFindings(issues, ctx.config, target);
  } catch (error) {
    return ctx.fail(
      StatusUnavailable,
      'findings-invalid',
      `Actionable findings evidence is invalid or incompletely attributed: ${errorMessage(error)}`,
    );
  }
  try {
    await revalidateFindingTarget(ctx, target);
  } catch (error) {
    ctx.evidence.findingsStatus = 'unavailable';
    ctx.evidence.findings = [];
    ctx.evidence.findingsTotal = 0;
    if (isAuthenticationError(error)) {
      return ctx.fail(StatusBlocked, 'auth-rejected', errorMessage(error));
    }
    return ctx.fail(
      StatusUnavailable,
      'findings-attribution',
      `Findings attribution could not be revalidated after paginated retrieval: ${errorMessage(error)}`,
    );
  }
  ctx.evidence.findings = findings;
  ctx.evidence.findingsTotal = findings.length;
  ctx.evidence.findingsStatus = 'available';
  if (findings.length > 0) {
    addDiagnostic(
      ctx.evidence,
      'warning',
      'findings-present',
      `${findings.length} actionable analyzer finding(s) were reported for the submitted analysis; the quality gate remains authoritative.`,
      ctx.cleanToken,
    );
  }
  return null;
}

const CI_PHASES = [
  initializeCiContext,
  validateCiProvenancePhase,
  validateCiEligibilityPhase,
  validateCiTokenPhase,
  loadCoveragePhase,
  verifyGitPhase,
  loadMetadataPhase,
  prepareCiApiPhase,
  verifyCiTaskPhase,
  verifyCiAnalysisPhase,
  verifyCiGatePhase,
  verifyCiFindingsPhase,
];

export async function collectCiEvidence(options = {}) {
  const ctx = createCiContext(options);
  for (const phase of CI_PHASES) {
    const failure = await phase(ctx);
    if (failure) {
      return ctx.finalize();
    }
  }
  return ctx.finalize();
}

const VALUE_FLAGS = new Set([
  '--repo-root',
  '--metadata',
  '--event',
  '--repository',
  '--head-sha',
  '--base-sha',
  '--base-ref',
  '--head-ref',
  '--head-repo',
  '--ref',
  '--run-id',
  '--run-attempt',
  '--pr-number',
  '--output',
  '--timeout',
  '--poll-interval',
  '--max-attempts',
  '--max-attribution-attempts',
]);

function parseDurationMs(value, flag) {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(String(value));
  if (!match) {
    throw new Error(`Invalid duration for ${flag}: ${value}`);
  }
  const multipliers = { ms: 1, s: 1000, m: 60000, h: 3600000 };
  const result = Math.round(Number(match[1]) * multipliers[match[2] ?? 'ms']);
  if (result <= 0) {
    throw new Error(`Invalid duration for ${flag}: ${value}`);
  }
  return result;
}

function parseCiArgs(argv) {
  const parsed = { help: false, repoRoot: '.', output: '' };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--') continue;
    if (flag === '--help' || flag === '-h') {
      parsed.help = true;
      continue;
    }
    if (flag === '--token' || flag.startsWith('--token=')) {
      throw new Error(
        'credentials are never accepted as CLI arguments; use the SONAR_TOKEN environment variable',
      );
    }
    if (!VALUE_FLAGS.has(flag)) {
      throw new Error(`Unexpected argument: ${flag}`);
    }
    const value = argv[index + 1];
    if (value === undefined || VALUE_FLAGS.has(value)) {
      throw new Error(`Missing value for ${flag}`);
    }
    index += 1;
    const key = flag
      .slice(2)
      .replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase());
    parsed[key] = value;
  }
  return parsed;
}

function usageText() {
  return [
    'Usage: node scripts/sonar/ci-evidence.mjs [options]',
    'Verifies the exact submitted SonarCloud task, analysis attribution, quality gate and findings for an enabled CI scanner job.',
    'Requires SONAR_TOKEN from the CI authentication step in the environment; credentials are never accepted as arguments.',
    '',
    'Options: --repo-root, --metadata, --event, --repository, --head-sha, --base-sha, --base-ref, --head-ref, --head-repo, --ref, --run-id, --run-attempt, --pr-number, --output, --timeout, --poll-interval, --max-attempts, --max-attribution-attempts, --help',
  ].join('\n');
}

function writeAtomic(path, data) {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
  const tempPath = join(
    directory,
    `.sonar-ci-evidence-${process.pid}-${Date.now()}.tmp`,
  );
  try {
    writeFileSync(tempPath, data);
    renameSync(tempPath, path);
  } finally {
    rmSync(tempPath, { force: true });
  }
}

function parseCiTimeouts(args) {
  return {
    timeoutMs: parseDurationMs(args.timeout ?? '5m', '--timeout'),
    pollIntervalMs: parseDurationMs(
      args.pollInterval ?? '3s',
      '--poll-interval',
    ),
  };
}

function resolveCiOutputPath(args, root) {
  if (!args.output) {
    return resolve(root, 'dist/sonar-ci-evidence/evidence.json');
  }
  return isAbsolute(args.output) ? args.output : resolve(root, args.output);
}

function writeCliError(stderr, message) {
  stderr.write(`sonar-ci-evidence: ${message}\n`);
  return ExitInvalid;
}

export async function runCiCli(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
  } = {},
) {
  let args;
  try {
    args = parseCiArgs(argv);
  } catch (error) {
    return writeCliError(stderr, errorMessage(error));
  }
  if (args.help) {
    stdout.write(`${usageText()}\n`);
    return ExitSuccess;
  }
  let timeouts;
  try {
    timeouts = parseCiTimeouts(args);
  } catch (error) {
    return writeCliError(stderr, errorMessage(error));
  }
  const root = resolve(cwd, args.repoRoot ?? '.');
  let config;
  try {
    config = loadCiConfig(root);
  } catch (error) {
    return writeCliError(
      stderr,
      `Sonar project configuration is invalid: ${errorMessage(error)}`,
    );
  }
  const evidence = await collectCiEvidence({
    repoRoot: root,
    config,
    metadataPath: args.metadata,
    event: args.event,
    repository: args.repository,
    headSha: args.headSha,
    baseSha: args.baseSha,
    baseRef: args.baseRef,
    headRef: args.headRef,
    headRepo: args.headRepo,
    ref: args.ref,
    runId: args.runId,
    runAttempt: args.runAttempt,
    prNumber: args.prNumber,
    token: env.SONAR_TOKEN ?? '',
    ...timeouts,
    maxAttempts: args.maxAttempts,
    maxAttributionAttempts: args.maxAttributionAttempts,
  });
  const data = `${JSON.stringify(evidence, null, 2)}\n`;
  stdout.write(data);
  try {
    writeAtomic(resolveCiOutputPath(args, root), data);
  } catch (error) {
    return writeCliError(stderr, `write output: ${errorMessage(error)}`);
  }
  if (evidence.status !== StatusPassed) {
    const last = evidence.diagnostics.at(-1);
    if (last) {
      stderr.write(`sonar-ci-evidence: ${last.code}: ${last.message}\n`);
    }
  }
  return evidence.exitCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runCiCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`sonar-ci-evidence: ${errorMessage(error)}\n`);
    process.exitCode = ExitUnavailable;
  }
}
