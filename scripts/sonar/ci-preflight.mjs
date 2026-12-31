#!/usr/bin/env node
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SonarApiClient } from './ci-api.mjs';
import {
  ExitInvalid,
  ExitSuccess,
  ExitUnavailable,
  StatusBlocked,
  StatusInvalid,
  StatusPassed,
  StatusUnavailable,
  exitCodeForStatus,
  loadCiConfig,
  redactSecrets,
  statusRank,
} from './ci-contract.mjs';

export const CI_PREFLIGHT_CONTRACT = 'sonar-ci-preflight';
export const CI_PREFLIGHT_SCHEMA_VERSION = 1;

const repositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const allowedPlans = new Set(['FREE', 'OSS', 'PAID', 'TEAM', 'ENTERPRISE']);
const allowedVisibility = new Set(['public', 'private']);

function createEvidence(options, now) {
  return {
    schemaVersion: CI_PREFLIGHT_SCHEMA_VERSION,
    contract: CI_PREFLIGHT_CONTRACT,
    status: StatusPassed,
    exitCode: ExitSuccess,
    generatedAt: now().toISOString(),
    repository: String(options.repository ?? ''),
    event: String(options.event ?? ''),
    provenance: {
      baseRef: String(options.baseRef ?? ''),
      headRef: String(options.headRef ?? ''),
      headRepo: String(options.headRepo ?? ''),
      prNumber: options.prNumber ? Number(options.prNumber) : null,
    },
    project: {
      key: String(options.config?.projectKey ?? ''),
      organization: String(options.config?.organization ?? ''),
      hostUrl: String(options.config?.hostUrl ?? ''),
    },
    capability: {
      plan: 'not-evaluated',
      projectVisibility: 'not-evaluated',
      analysisMode: 'not-evaluated',
    },
    eligibility: {
      event: String(options.event ?? ''),
      target: '',
      ciAnalysis: 'not-evaluated',
    },
    diagnostics: [],
    limitations: [
      'Read-only CI capability preflight; it does not upload analysis data or change provider settings.',
      'FREE plan supports main-branch analysis and pull-request analysis only when targeting the main branch.',
      'Stacked pull requests based on non-main branches, forks and automatic-analysis projects are blocked or deferred until owner cutover.',
    ],
  };
}

function addFailure(evidence, status, code, message, token) {
  if (statusRank(status) < statusRank(evidence.status)) {
    evidence.status = status;
  }
  evidence.exitCode = exitCodeForStatus(evidence.status);
  evidence.diagnostics.push({
    code,
    severity: status === StatusPassed ? 'info' : 'error',
    message: redactSecrets(message, token),
  });
}

function invalidProvenance(evidence, message, token) {
  addFailure(evidence, StatusInvalid, 'provenance-invalid', message, token);
  return false;
}

function blockedPreflight(evidence, code, message, token) {
  addFailure(evidence, StatusBlocked, code, message, token);
  return false;
}

function validatePushPolicy(evidence, { baseRef, prNumber }, token) {
  if (prNumber) {
    return invalidProvenance(
      evidence,
      'push provenance must not include prNumber',
      token,
    );
  }
  if (!baseRef) {
    return invalidProvenance(evidence, 'baseRef is required', token);
  }
  if (baseRef !== 'main') {
    return blockedPreflight(
      evidence,
      'non-main-push-unsupported',
      `Push analysis is prepared for main only; ${JSON.stringify(baseRef)} is not supported.`,
      token,
    );
  }
  evidence.eligibility.target = 'main';
  return true;
}

function validatePullRequestPolicy(evidence, options, token) {
  const { baseRef, headRef, headRepo, prNumber, repository } = options;
  const pr = Number(prNumber);
  if (!Number.isInteger(pr) || pr <= 0) {
    return invalidProvenance(
      evidence,
      'pull_request provenance requires a positive prNumber',
      token,
    );
  }
  if (!baseRef || !headRef) {
    return invalidProvenance(
      evidence,
      'baseRef and headRef are required',
      token,
    );
  }
  if (String(headRepo ?? '') !== String(repository)) {
    return blockedPreflight(
      evidence,
      'fork-unsupported',
      'Fork pull request analysis is deferred; run trusted same-repository pull requests only.',
      token,
    );
  }
  if (baseRef !== 'main') {
    return blockedPreflight(
      evidence,
      'stack-base-unsupported',
      `Stacked pull request base ${JSON.stringify(baseRef)} is explicitly deferred until retargeted to main; no analysis target was faked.`,
      token,
    );
  }
  evidence.eligibility.target = 'pull-request-main';
  return true;
}

function validatePolicy(evidence, options, token) {
  const { event, repository } = options;
  if (!repositoryPattern.test(String(repository ?? ''))) {
    return invalidProvenance(evidence, 'repository must be owner/name', token);
  }
  if (event === 'push') {
    return validatePushPolicy(evidence, options, token);
  }
  if (event === 'pull_request') {
    return validatePullRequestPolicy(evidence, options, token);
  }
  return invalidProvenance(
    evidence,
    'event must be push or pull_request',
    token,
  );
}

function failPreflightApi(evidence, error, fallbackCode, label, token) {
  const message = error instanceof Error ? error.message : String(error);
  addFailure(
    evidence,
    error?.authentication ? StatusBlocked : StatusUnavailable,
    error?.authentication ? 'auth-rejected' : fallbackCode,
    `${label}: ${message}`,
    token,
  );
  return evidence;
}

function createPreflightApi(evidence, options, token) {
  try {
    return (
      options.api ??
      new SonarApiClient({
        baseUrl: options.config.hostUrl,
        organization: options.config.organization,
        projectKey: options.config.projectKey,
        token,
        fetchImpl: options.fetchImpl,
        maxAttempts: options.apiMaxAttempts,
        baseDelayMs: options.apiBaseDelayMs,
        maxDelayMs: options.apiMaxDelayMs,
        requestTimeoutMs: options.apiRequestTimeoutMs,
        sleep: options.sleep,
      })
    );
  } catch (error) {
    addFailure(
      evidence,
      StatusUnavailable,
      'api-config-invalid',
      error instanceof Error ? error.message : String(error),
      token,
    );
    return null;
  }
}

async function resolvePlanCapability(evidence, api, options, token) {
  let organization;
  try {
    organization = await api.checkOrganization(options.config.organization);
  } catch (error) {
    failPreflightApi(
      evidence,
      error,
      'capability-unavailable',
      'organization capability',
      token,
    );
    return null;
  }
  const plan = String(organization.subscription ?? '')
    .trim()
    .toUpperCase();
  evidence.capability.plan = allowedPlans.has(plan) ? plan : 'unknown';
  if (!allowedPlans.has(plan)) {
    addFailure(
      evidence,
      StatusBlocked,
      'plan-unknown',
      `SonarCloud plan ${JSON.stringify(plan)} is unsupported or unverified for CI analysis.`,
      token,
    );
    return null;
  }
  return plan;
}

async function verifyProjectCapability(evidence, api, options, plan, token) {
  let project;
  try {
    project = await api.checkProject(
      options.config.organization,
      options.config.projectKey,
    );
  } catch (error) {
    failPreflightApi(
      evidence,
      error,
      'project-validation',
      'project validation',
      token,
    );
    return false;
  }
  if (
    project.key !== options.config.projectKey ||
    project.organization !== options.config.organization ||
    project.qualifier !== 'TRK'
  ) {
    addFailure(
      evidence,
      StatusBlocked,
      'project-mismatch',
      'Sonar project identity does not match the configured project/organization/qualifier.',
      token,
    );
    return false;
  }
  const visibility = String(project.visibility ?? '')
    .trim()
    .toLowerCase();
  evidence.capability.projectVisibility = allowedVisibility.has(visibility)
    ? visibility
    : 'unknown';
  if (!allowedVisibility.has(visibility)) {
    addFailure(
      evidence,
      StatusBlocked,
      'project-visibility-unknown',
      'Project visibility is unknown; capability cannot be verified.',
      token,
    );
    return false;
  }
  if (plan === 'OSS' && visibility !== 'public') {
    addFailure(
      evidence,
      StatusBlocked,
      'project-visibility-ineligible',
      'SonarCloud OSS plan CI analysis requires a verified public project.',
      token,
    );
    return false;
  }
  return true;
}

async function verifyAnalysisModeCapability(evidence, api, options, token) {
  let analysisMode;
  try {
    analysisMode = await api.checkAnalysisMode(
      options.config.organization,
      options.config.projectKey,
    );
  } catch (error) {
    failPreflightApi(evidence, error, 'analysis-mode', 'analysis mode', token);
    return false;
  }
  evidence.capability.analysisMode = analysisMode.mode;
  if (analysisMode.mode === 'automatic') {
    addFailure(
      evidence,
      StatusBlocked,
      'auto-analysis-enabled',
      'Automatic analysis is enabled; CI scanner upload is blocked to avoid colliding with automatic analysis.',
      token,
    );
    return false;
  }
  if (analysisMode.mode !== 'ci-based') {
    addFailure(
      evidence,
      StatusBlocked,
      'analysis-mode-unknown',
      'Explicit CI-based analysis mode (sonar.autoscan.enabled=false) could not be verified.',
      token,
    );
    return false;
  }
  return true;
}

export async function collectCiPreflight(options = {}) {
  const token = String(options.token ?? '').trim();
  const now = options.now ?? (() => new Date());
  const evidence = createEvidence(options, now);
  if (!validatePolicy(evidence, options, token)) {
    return evidence;
  }
  if (!token) {
    addFailure(
      evidence,
      StatusBlocked,
      'auth-missing',
      'SONAR_TOKEN is required from the CI authentication step; credentials are never accepted as CLI arguments.',
      token,
    );
    return evidence;
  }
  const api = createPreflightApi(evidence, options, token);
  if (!api) {
    return evidence;
  }
  const plan = await resolvePlanCapability(evidence, api, options, token);
  if (!plan) {
    return evidence;
  }
  if (!(await verifyProjectCapability(evidence, api, options, plan, token))) {
    return evidence;
  }
  if (!(await verifyAnalysisModeCapability(evidence, api, options, token))) {
    return evidence;
  }
  evidence.eligibility.ciAnalysis = 'eligible';
  return evidence;
}

const VALUE_FLAGS = new Set([
  '--repo-root',
  '--event',
  '--repository',
  '--base-ref',
  '--head-ref',
  '--head-repo',
  '--pr-number',
  '--output',
  '--timeout',
]);

function parseArgs(argv) {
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

function writeAtomic(path, data) {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
  const tempPath = joinTemp(path);
  try {
    writeFileSync(tempPath, data);
    renameSync(tempPath, path);
  } finally {
    rmSync(tempPath, { force: true });
  }
}

function joinTemp(path) {
  return `${path}.${process.pid}.${Date.now()}.tmp`;
}

function finalize(evidence) {
  evidence.exitCode = exitCodeForStatus(evidence.status);
  return evidence;
}

export async function runPreflightCli(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    fetchImpl = globalThis.fetch,
    now = () => new Date(),
  } = {},
) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    stderr.write(`sonar-ci-preflight: ${error.message}\n`);
    return ExitInvalid;
  }
  if (args.help) {
    stdout.write('Usage: node scripts/sonar/ci-preflight.mjs [options]\n');
    return ExitSuccess;
  }
  const root = resolve(cwd, args.repoRoot ?? '.');
  let config;
  try {
    config = loadCiConfig(root);
  } catch (error) {
    const evidence = finalize({
      ...createEvidence(
        {
          repository: args.repository,
          event: args.event,
          baseRef: args.baseRef,
          headRef: args.headRef,
          headRepo: args.headRepo,
          prNumber: args.prNumber,
          config: null,
        },
        now,
      ),
      status: StatusInvalid,
      diagnostics: [
        {
          code: 'config-invalid',
          severity: 'error',
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    });
    emitPreflight(evidence, args, root, stdout, stderr);
    return evidence.exitCode;
  }
  const evidence = await collectCiPreflight({
    repoRoot: root,
    config,
    token: env.SONAR_TOKEN ?? '',
    event: args.event,
    repository: args.repository,
    baseRef: args.baseRef,
    headRef: args.headRef,
    headRepo: args.headRepo,
    prNumber: args.prNumber,
    fetchImpl,
    now,
  });
  finalize(evidence);
  emitPreflight(evidence, args, root, stdout, stderr);
  return evidence.exitCode;
}

function emitPreflight(evidence, args, root, stdout, stderr) {
  const data = `${JSON.stringify(evidence, null, 2)}\n`;
  stdout.write(data);
  if (args.output) {
    const output = isAbsolute(args.output)
      ? args.output
      : resolve(root, args.output);
    writeAtomic(output, data);
  }
  if (evidence.status !== StatusPassed) {
    const diagnostic = evidence.diagnostics.at(-1);
    if (diagnostic) {
      stderr.write(
        `sonar-ci-preflight: ${diagnostic.code}: ${diagnostic.message}\n`,
      );
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runPreflightCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `sonar-ci-preflight: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = ExitUnavailable;
  }
}
