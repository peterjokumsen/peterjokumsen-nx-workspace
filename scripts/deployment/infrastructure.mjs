#!/usr/bin/env node
import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { validateCiManifest } from '../ci/affected-manifest.mjs';
import { parseModeArgs, runCliMain } from '../ci/cli-args.mjs';
import { formatGithubOutput } from '../ci/github-output.mjs';
import { isRecord } from '../ci/validation.mjs';
import {
  buildBicepParameters,
  getApplication,
  loadDeploymentConfig,
} from './config.mjs';
import {
  INFRASTRUCTURE_MINIMUM_AZURE_CLI_VERSION,
  INFRASTRUCTURE_WHAT_IF_VALIDATION_LEVEL,
} from './identities.mjs';
import { createCliOnboardingAdapter } from './onboarding-adapters.mjs';
import {
  validatePushContext,
  validateWorkflowContext,
} from './validate-manifest.mjs';

export const INFRASTRUCTURE_PLAN_SCHEMA_VERSION = 1;
export const INFRASTRUCTURE_PLAN_KIND = 'infrastructure-plan';
export const INFRASTRUCTURE_PLAN_INDEX_KIND = 'infrastructure-plan-index';
export const INFRASTRUCTURE_ARTIFACT_NAME = 'infrastructure-plan';
export const EXPECTED_REPOSITORY = 'peterjokumsen/peterjokumsen-nx-workspace';
export const MINIMUM_AZURE_CLI_VERSION =
  INFRASTRUCTURE_MINIMUM_AZURE_CLI_VERSION;
export const WHAT_IF_VALIDATION_LEVEL = INFRASTRUCTURE_WHAT_IF_VALIDATION_LEVEL;
export const PLAN_INTEGRITY_KEY_ENV = 'INFRASTRUCTURE_PLAN_INTEGRITY_KEY';
export const MINIMUM_PLAN_INTEGRITY_KEY_LENGTH = 32;
const PROCESS_PLAN_INTEGRITY_KEY = randomBytes(32).toString('hex');
const CHANGE_SUMMARY_KEYS = new Set([
  'changeType',
  'resourceId',
  'resourceType',
  'symbolicName',
  'propertyPaths',
]);
const HMAC_HEX_PATTERN = /^[0-9a-f]{64}$/;

const CHANGE_TYPES = new Map(
  [
    'NoChange',
    'NoEffect',
    'Create',
    'Modify',
    'Delete',
    'Deploy',
    'Ignore',
    'Unsupported',
  ].map((value) => [value.toLowerCase(), value]),
);
const INCOMPLETE_CHANGE_TYPES = new Set(['Deploy', 'Ignore', 'Unsupported']);
const NOOP_CHANGE_TYPES = new Set(['NoChange', 'NoEffect']);
const SHA_PATTERN = /^[0-9a-f]{40}$/i;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function compareStrings(left, right) {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function canonicalJson(value) {
  if (
    value === undefined ||
    typeof value === 'function' ||
    typeof value === 'symbol'
  ) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort(compareStrings)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function resolveIntegrityKey(integrityKey) {
  if (integrityKey === undefined || integrityKey === null) {
    return PROCESS_PLAN_INTEGRITY_KEY;
  }
  assert(
    typeof integrityKey === 'string' &&
      integrityKey.trim().length >= MINIMUM_PLAN_INTEGRITY_KEY_LENGTH,
    `Infrastructure plan integrity key must be at least ${MINIMUM_PLAN_INTEGRITY_KEY_LENGTH} characters.`,
  );
  return integrityKey.trim();
}

export function readPlanIntegrityKeyFromEnvironment(environment = process.env) {
  const key = environment[PLAN_INTEGRITY_KEY_ENV];
  if (
    typeof key !== 'string' ||
    key.trim().length < MINIMUM_PLAN_INTEGRITY_KEY_LENGTH
  ) {
    throw new Error(
      `Missing or short ${PLAN_INTEGRITY_KEY_ENV}; configure a high-entropy shared secret of at least ${MINIMUM_PLAN_INTEGRITY_KEY_LENGTH} characters in the relevant infrastructure environment.`,
    );
  }
  return key.trim();
}

function hmacHex(key, purpose, value) {
  return createHmac('sha256', key).update(`${purpose}\n${value}`).digest('hex');
}

function listBicepFiles(root, directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listBicepFiles(root, path));
    } else if (entry.isFile() && entry.name.endsWith('.bicep')) {
      files.push(path);
    }
  }
  return files.sort((left, right) =>
    relative(root, left).localeCompare(relative(root, right)),
  );
}

export function computeTemplateDigest(workspaceRoot, templatePath) {
  const fullTemplatePath = join(workspaceRoot, templatePath);
  assert(
    existsSync(fullTemplatePath),
    `Infrastructure template '${templatePath}' is missing.`,
  );
  const templateDirectory = join(workspaceRoot, '.biceps');
  const directory = existsSync(templateDirectory)
    ? templateDirectory
    : join(fullTemplatePath, '..');
  const hash = createHash('sha256');
  for (const file of listBicepFiles(workspaceRoot, directory)) {
    hash.update(`${relative(workspaceRoot, file)}\n`);
    hash.update(readFileSync(file));
    hash.update('\n');
  }
  return hash.digest('hex');
}

export function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(
    String(version ?? '').trim(),
  );
  if (!match) {
    throw new Error(`Unsupported Azure CLI version '${String(version)}'.`);
  }
  return match.slice(1).map(Number);
}

export function compareVersions(left, right) {
  const leftParts = parseVersion(left);
  const rightParts = parseVersion(right);
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) {
      return leftParts[index] - rightParts[index];
    }
  }
  return 0;
}

export function assertSupportedAzureCliVersion(version) {
  assert(
    compareVersions(version, MINIMUM_AZURE_CLI_VERSION) >= 0,
    `Azure CLI ${version} is unsupported; ProviderNoRbac what-if requires Azure CLI ${MINIMUM_AZURE_CLI_VERSION} or later.`,
  );
  return version;
}

function redactText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/(['"])(?:\\.|(?!\1).)*\1/g, '[redacted]')
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      '[redacted-id]',
    )
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[redacted-email]')
    .replace(/\b(?:[a-z0-9+/]{24,}={0,2}|[0-9a-f]{32,})\b/gi, '[redacted]')
    .trim()
    .slice(0, 240);
}

function extractChangeArray(payload) {
  if (Array.isArray(payload)) {
    return payload;
  }
  if (Array.isArray(payload?.changes)) {
    return payload.changes;
  }
  if (Array.isArray(payload?.properties?.changes)) {
    return payload.properties.changes;
  }
  return null;
}

function extractArray(source, key) {
  if (Array.isArray(source?.[key])) {
    return source[key];
  }
  if (Array.isArray(source?.properties?.[key])) {
    return source.properties[key];
  }
  return [];
}

function extractDiagnostics(payload) {
  return extractArray(payload, 'diagnostics')
    .map((entry) =>
      redactText(
        isRecord(entry)
          ? (entry.message ?? entry.code ?? entry.type ?? '')
          : entry,
      ),
    )
    .filter(Boolean);
}

function extractPropertyPaths(change) {
  const delta = extractArray(change, 'delta');
  return [
    ...new Set(
      delta
        .map((entry) => entry?.path)
        .filter((path) => typeof path === 'string' && path.length > 0),
    ),
  ]
    .sort(compareStrings)
    .slice(0, 25);
}

function normalizedIntegrityValue(source, key) {
  if (isRecord(source) && Object.hasOwn(source, key)) {
    return source[key];
  }
  if (isRecord(source?.properties) && Object.hasOwn(source.properties, key)) {
    return source.properties[key];
  }
  return undefined;
}

function normalizeDeltaIntegrity(change) {
  return extractArray(change, 'delta')
    .map((entry) => {
      if (!isRecord(entry)) {
        return entry;
      }
      return Object.fromEntries(
        Object.keys(entry)
          .sort(compareStrings)
          .filter((key) => entry[key] !== undefined)
          .map((key) => [key, entry[key]]),
      );
    })
    .map((entry) => ({ entry, canonical: canonicalJson(entry) }))
    .sort((left, right) => compareStrings(left.canonical, right.canonical))
    .map(({ entry }) => entry);
}

function normalizeChangeIntegrity(rawChange) {
  if (!isRecord(rawChange)) {
    return { invalid: true, value: rawChange ?? null };
  }
  const changeType =
    CHANGE_TYPES.get(String(rawChange.changeType ?? '').toLowerCase()) ??
    (typeof rawChange.changeType === 'string' ? rawChange.changeType : '');
  return {
    changeType,
    resourceId:
      typeof rawChange.resourceId === 'string' ? rawChange.resourceId : '',
    resourceType:
      typeof rawChange.resourceType === 'string' ? rawChange.resourceType : '',
    symbolicName:
      typeof rawChange.symbolicName === 'string' ? rawChange.symbolicName : '',
    before: normalizedIntegrityValue(rawChange, 'before'),
    after: normalizedIntegrityValue(rawChange, 'after'),
    delta: normalizeDeltaIntegrity(rawChange),
    unsupportedReason:
      typeof rawChange.unsupportedReason === 'string'
        ? rawChange.unsupportedReason
        : undefined,
  };
}

function computeChangeIntegrity(payload, key) {
  const normalizedChanges = (extractChangeArray(payload) ?? [])
    .map(normalizeChangeIntegrity)
    .map((value) => ({ value, canonical: canonicalJson(value) }))
    .sort((left, right) => compareStrings(left.canonical, right.canonical))
    .map(({ value }) => value);
  return hmacHex(
    key,
    'infrastructure-change-integrity:v1',
    canonicalJson(normalizedChanges),
  );
}

function normalizeChange(change) {
  if (!isRecord(change)) {
    return { invalid: true };
  }
  const changeType = CHANGE_TYPES.get(
    String(change.changeType ?? '').toLowerCase(),
  );
  const resourceId =
    typeof change.resourceId === 'string' ? change.resourceId : '';
  if (!changeType || resourceId.length === 0) {
    return { invalid: true };
  }
  const propertyPaths = extractPropertyPaths(change);
  const summary = {
    changeType,
    resourceId,
    resourceType:
      typeof change.resourceType === 'string' ? change.resourceType : '',
    symbolicName:
      typeof change.symbolicName === 'string' ? change.symbolicName : '',
    propertyPaths,
  };
  return {
    invalid: false,
    changeType,
    resourceId,
    incomplete: INCOMPLETE_CHANGE_TYPES.has(changeType),
    destructive: changeType === 'Delete',
    notable: !NOOP_CHANGE_TYPES.has(changeType),
    summary,
    diagnostic:
      typeof change.unsupportedReason === 'string' && change.unsupportedReason
        ? redactText(change.unsupportedReason)
        : '',
  };
}

function isPrimaryResource(change, binding) {
  const resourceId = change.resourceId.toLowerCase();
  const resourceGroup = binding.application.resourceGroup.toLowerCase();
  const swaName = binding.application.swaName.toLowerCase();
  return (
    resourceId.endsWith(`/resourcegroups/${resourceGroup}`) ||
    resourceId.includes(
      `/resourcegroups/${resourceGroup}/providers/microsoft.web/staticsites/${swaName}`,
    )
  );
}

function isFailedPayload(payload) {
  if (Array.isArray(payload)) {
    return false;
  }
  if (!isRecord(payload)) {
    return true;
  }
  if (payload.error ?? payload.properties?.error) {
    return true;
  }
  const status = payload.status ?? payload.properties?.provisioningState;
  if (
    status &&
    !['succeeded', 'success'].includes(String(status).toLowerCase())
  ) {
    return true;
  }
  return false;
}

function summarizeWhatIfChanges({ rawChanges, binding, diagnostics }) {
  let incomplete = false;
  let destructive = false;
  let missing = false;
  const changeSummary = [];
  for (const rawChange of rawChanges ?? []) {
    const change = normalizeChange(rawChange);
    if (change.invalid) {
      incomplete = true;
      diagnostics.push('What-if response contained an invalid change entry.');
      continue;
    }
    if (change.incomplete) {
      incomplete = true;
      diagnostics.push(
        change.diagnostic ||
          `Incomplete what-if analysis (${change.changeType}) for ${change.summary.resourceId}.`,
      );
    } else if (change.diagnostic) {
      diagnostics.push(change.diagnostic);
    }
    destructive = destructive || change.destructive;
    if (change.changeType === 'Create' && isPrimaryResource(change, binding)) {
      missing = true;
    }
    changeSummary.push(change.summary);
  }
  changeSummary.sort((left, right) =>
    compareStrings(
      `${left.resourceId}:${left.changeType}`,
      `${right.resourceId}:${right.changeType}`,
    ),
  );
  return { incomplete, destructive, missing, changeSummary };
}

function whatIfClassification({
  incomplete,
  missing,
  notable,
  infrastructureChanged,
}) {
  if (incomplete) {
    return 'indeterminate';
  }
  if (!notable) {
    return 'verified-no-op';
  }
  if (missing) {
    return 'missing';
  }
  return infrastructureChanged === false ? 'drifted' : 'changed';
}

export function classifyWhatIfResult({
  payload,
  binding,
  infrastructureChanged = true,
}) {
  const diagnostics = extractDiagnostics(payload);
  const rawChanges = extractChangeArray(payload);
  const failed = !rawChanges || isFailedPayload(payload);
  if (failed && diagnostics.length === 0) {
    diagnostics.push('What-if response omitted verifiable change analysis.');
  }
  const changes = summarizeWhatIfChanges({
    rawChanges,
    binding,
    diagnostics,
  });
  const incomplete = failed || changes.incomplete;
  const notable = changes.changeSummary.some(
    (change) => !NOOP_CHANGE_TYPES.has(change.changeType),
  );
  return {
    classification: whatIfClassification({
      incomplete,
      missing: changes.missing,
      notable,
      infrastructureChanged,
    }),
    incomplete,
    destructive: changes.destructive,
    changeSummary: changes.changeSummary,
    diagnostics: [...new Set(diagnostics)].slice(0, 25),
  };
}

export function getInfrastructureTargets({ config, manifest }) {
  validateCiManifest(manifest);
  if (manifest.infrastructureChanged !== true) {
    return {
      targets: [],
      skipped: [],
      reason:
        'Infrastructure files were not changed in the originating CI run.',
    };
  }
  const candidateNames =
    manifest.deployableProjects.length > 0
      ? manifest.deployableProjects
      : config.applications.map((app) => app.name);
  for (const name of candidateNames) {
    getApplication(config, name);
  }
  const targets = [];
  const skipped = [];
  for (const name of new Set(candidateNames)) {
    const app = getApplication(config, name);
    if (!app.enabled) {
      skipped.push({ app: name, reason: 'Application is disabled.' });
      continue;
    }
    if (!app.production.enabled || !app.production.provision.enabled) {
      skipped.push({
        app: name,
        reason: 'Production infrastructure provisioning is not enabled.',
      });
      continue;
    }
    if (app.name === 'family-quest' || app.production.authorizationVariable) {
      skipped.push({
        app: name,
        reason:
          'Activation-gated/Family Quest infrastructure is excluded from automatic workflow.',
      });
      continue;
    }
    targets.push(app);
  }
  return {
    targets,
    skipped,
    reason:
      targets.length > 0
        ? 'Eligible registered applications selected for infrastructure planning.'
        : 'No eligible registered applications require infrastructure planning.',
  };
}

export function validateTrustedInfrastructureContext({
  manifest,
  context,
  currentMainSha,
}) {
  const validatedManifest = validateCiManifest(manifest);
  assert(
    validatedManifest.source.event === 'push',
    'Infrastructure workflow only accepts trusted main push manifests.',
  );
  assert(
    validatedManifest.infrastructureChanged === true,
    'Infrastructure manifest does not declare changed infrastructure.',
  );
  assert(isRecord(context), 'Trusted workflow context is required.');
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
  assert(!contextError, contextError ?? 'Invalid workflow context.');
  assert(
    run.head_repository?.full_name === EXPECTED_REPOSITORY,
    'Originating CI head repository is not trusted.',
  );
  const pushError = validatePushContext(run, validatedManifest, {
    currentMainSha,
  });
  assert(!pushError, pushError ?? 'Invalid trusted main push context.');
  assert(
    SHA_PATTERN.test(String(currentMainSha ?? '')),
    'Current main SHA is required for infrastructure planning.',
  );
  return { manifest: validatedManifest, run };
}

function validateSubscriptionId(subscriptionId) {
  assert(
    typeof subscriptionId === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(subscriptionId),
    'An explicit subscription target is required.',
  );
}

function validateRunIdentity({ workflowRunId, workflowRunAttempt }) {
  assert(
    /^[1-9]\d*$/.test(String(workflowRunId ?? '')),
    'Workflow run id is required for infrastructure plan provenance.',
  );
  assert(
    /^[1-9]\d*$/.test(String(workflowRunAttempt ?? '')),
    'Workflow run attempt is required for infrastructure plan provenance.',
  );
}

export function buildInfrastructurePlanBinding({
  config,
  app,
  manifest,
  subscriptionId,
  workflowRunId,
  workflowRunAttempt,
  workspaceRoot,
}) {
  validateSubscriptionId(subscriptionId);
  validateRunIdentity({ workflowRunId, workflowRunAttempt });
  const canonicalBicep = buildBicepParameters(config, app, manifest.source.sha);
  const bicep = {
    template: canonicalBicep.template,
    location: canonicalBicep.location,
    deploymentName: canonicalBicep.deploymentName,
    parameters: { ...canonicalBicep.parameters },
  };
  const expectedResource = {
    resourceGroup: app.production.resourceGroup,
    swaName: app.production.resourceName,
    sku: 'Free',
    tier: 'Free',
    stagingEnvironmentPolicy:
      bicep.parameters.stagingEnvironmentPolicy ?? 'Enabled',
  };
  return {
    schemaVersion: INFRASTRUCTURE_PLAN_SCHEMA_VERSION,
    kind: INFRASTRUCTURE_PLAN_KIND,
    repository: EXPECTED_REPOSITORY,
    branch: 'main',
    event: 'push',
    source: {
      commitSha: manifest.source.sha,
      baseSha: manifest.source.baseSha,
      ciRunId: manifest.workflow.runId,
      ciRunAttempt: manifest.workflow.runAttempt,
    },
    workflow: {
      runId: String(workflowRunId),
      runAttempt: String(workflowRunAttempt),
    },
    target: { subscriptionId },
    application: {
      name: app.name,
      project: app.project,
      subDomain: app.subDomain,
      resourceGroup: expectedResource.resourceGroup,
      swaName: expectedResource.swaName,
    },
    resource: expectedResource,
    bicep,
    templateDigest: computeTemplateDigest(workspaceRoot, bicep.template),
  };
}

function planFingerprintPayload(plan) {
  return {
    schemaVersion: plan.schemaVersion,
    kind: plan.kind,
    repository: plan.repository,
    branch: plan.branch,
    event: plan.event,
    source: {
      commitSha: plan.source?.commitSha,
      baseSha: plan.source?.baseSha,
      ciRunId: plan.source?.ciRunId,
      ciRunAttempt: plan.source?.ciRunAttempt,
    },
    workflow: {
      runId: plan.workflow?.runId,
      runAttempt: plan.workflow?.runAttempt,
    },
    target: { subscriptionId: plan.target?.subscriptionId },
    application: plan.application,
    resource: plan.resource,
    bicep: plan.bicep,
    templateDigest: plan.templateDigest,
    infrastructureChanged: plan.infrastructureChanged,
    classification: plan.classification,
    destructive: plan.destructive,
    incomplete: plan.incomplete,
    changeSummary: plan.changeSummary,
    changeIntegrity: plan.changeIntegrity,
  };
}

export function computePlanFingerprint(plan, integrityKey) {
  const key = resolveIntegrityKey(integrityKey);
  return hmacHex(
    key,
    'infrastructure-plan-fingerprint:v1',
    canonicalJson(planFingerprintPayload(plan)),
  );
}

export function createInfrastructurePlan({
  binding,
  payload,
  infrastructureChanged = true,
  integrityKey,
}) {
  const key = resolveIntegrityKey(integrityKey);
  const classified = classifyWhatIfResult({
    payload,
    binding,
    infrastructureChanged,
  });
  const plan = {
    ...binding,
    infrastructureChanged: infrastructureChanged === true,
    classification: classified.classification,
    incomplete: classified.incomplete,
    destructive: classified.destructive,
    changeSummary: classified.changeSummary,
    diagnostics: classified.diagnostics,
    changeIntegrity: computeChangeIntegrity(payload, key),
    redacted: true,
  };
  return {
    ...plan,
    planFingerprint: computePlanFingerprint(plan, key),
  };
}

function validatePlanBindingShape(plan) {
  assert(isRecord(plan), 'Infrastructure plan must be an object.');
  assert(
    plan.schemaVersion === INFRASTRUCTURE_PLAN_SCHEMA_VERSION &&
      plan.kind === INFRASTRUCTURE_PLAN_KIND,
    'Unsupported infrastructure plan schema.',
  );
  assert(
    plan.repository === EXPECTED_REPOSITORY &&
      plan.branch === 'main' &&
      plan.event === 'push',
    'Infrastructure plan must be bound to trusted main push context.',
  );
  assert(
    SHA_PATTERN.test(String(plan.source?.commitSha ?? '')) &&
      SHA_PATTERN.test(String(plan.source?.baseSha ?? '')),
    'Infrastructure plan source commit provenance is invalid.',
  );
  assert(
    isRecord(plan.source) && isRecord(plan.workflow) && isRecord(plan.target),
    'Infrastructure plan provenance and target bindings are required.',
  );
  validateSubscriptionId(plan.target.subscriptionId);
  validateRunIdentity({
    workflowRunId: plan.source.ciRunId,
    workflowRunAttempt: plan.source.ciRunAttempt,
  });
  validateRunIdentity({
    workflowRunId: plan.workflow.runId,
    workflowRunAttempt: plan.workflow.runAttempt,
  });
  assert(
    isRecord(plan.application),
    'Infrastructure plan application is required.',
  );
  assert(
    typeof plan.application.name === 'string' &&
      plan.application.name.length > 0,
    'Infrastructure plan application name is required.',
  );
  assert(
    isRecord(plan.bicep),
    'Infrastructure plan Bicep binding is required.',
  );
  assert(plan.redacted === true, 'Infrastructure plan must be redacted.');
}

function validatePlanExpected({ plan, config, workspaceRoot, expected }) {
  const app = getApplication(config, plan.application.name);
  assert(
    !expected.app || expected.app === app.name,
    `Infrastructure plan app '${app.name}' does not match requested '${expected.app}'.`,
  );
  assert(
    !expected.subscriptionId ||
      expected.subscriptionId === plan.target.subscriptionId,
    'Infrastructure plan subscription does not match the explicit target.',
  );
  assert(
    !expected.currentMainSha ||
      expected.currentMainSha === plan.source.commitSha,
    'Infrastructure plan is stale relative to current main.',
  );
  assert(
    !expected.planRunId || String(expected.planRunId) === plan.workflow.runId,
    'Infrastructure plan workflow run provenance does not match.',
  );
  assert(
    app.enabled &&
      app.production.enabled &&
      app.production.provision.enabled &&
      app.name !== 'family-quest' &&
      !app.production.authorizationVariable,
    `Application '${app.name}' is not authorized for infrastructure provisioning.`,
  );
  assert(
    config.infrastructure.template === plan.bicep.template,
    'Infrastructure plan template does not match the registry template.',
  );
  const canonicalBicep = buildInfrastructurePlanBinding({
    config,
    app,
    manifest: {
      source: {
        sha: plan.source.commitSha,
        baseSha: plan.source.baseSha,
      },
      workflow: {
        runId: plan.source.ciRunId,
        runAttempt: plan.source.ciRunAttempt,
      },
    },
    subscriptionId: plan.target.subscriptionId,
    workflowRunId: plan.workflow.runId,
    workflowRunAttempt: plan.workflow.runAttempt,
    workspaceRoot,
  }).bicep;
  assert(
    canonicalJson(canonicalBicep) === canonicalJson(plan.bicep),
    'Infrastructure plan parameters do not match trusted registry/template parameters.',
  );
  assert(
    plan.templateDigest ===
      computeTemplateDigest(workspaceRoot, config.infrastructure.template),
    'Infrastructure plan template digest is stale or untrusted.',
  );
  assert(
    plan.application.resourceGroup === app.production.resourceGroup &&
      plan.application.swaName === app.production.resourceName &&
      isRecord(plan.resource) &&
      plan.resource.resourceGroup === app.production.resourceGroup &&
      plan.resource.swaName === app.production.resourceName &&
      plan.resource.sku === 'Free' &&
      plan.resource.tier === 'Free',
    'Infrastructure plan resource target is unauthorized or not Free tier.',
  );
  assert(
    plan.resource.stagingEnvironmentPolicy ===
      (plan.bicep.parameters.stagingEnvironmentPolicy ?? 'Enabled'),
    'Infrastructure plan staging environment policy is inconsistent.',
  );
  assert(
    plan.bicep.parameters.dailyQuotaGb ===
      (app.production.provision.parameters?.dailyQuotaGb ??
        plan.bicep.parameters.dailyQuotaGb) &&
      plan.bicep.parameters.appInsightsSamplingPercentage ===
        (app.production.provision.parameters?.appInsightsSamplingPercentage ??
          plan.bicep.parameters.appInsightsSamplingPercentage),
    'Infrastructure plan telemetry guardrails do not match the registry.',
  );
}

function isValidChangeSummaryEntry(change) {
  return (
    isRecord(change) &&
    Object.keys(change).every((key) => CHANGE_SUMMARY_KEYS.has(key)) &&
    typeof change.changeType === 'string' &&
    change.changeType.length > 0 &&
    typeof change.resourceId === 'string' &&
    change.resourceId.length > 0 &&
    (change.resourceType === undefined ||
      typeof change.resourceType === 'string') &&
    (change.symbolicName === undefined ||
      typeof change.symbolicName === 'string') &&
    Array.isArray(change.propertyPaths) &&
    change.propertyPaths.every((path) => typeof path === 'string')
  );
}

export function validateInfrastructurePlan({
  plan,
  config,
  workspaceRoot,
  expected = {},
  integrityKey,
}) {
  const key = resolveIntegrityKey(integrityKey);
  validatePlanBindingShape(plan);
  validatePlanExpected({ plan, config, workspaceRoot, expected });
  assert(
    typeof plan.changeIntegrity === 'string' &&
      HMAC_HEX_PATTERN.test(plan.changeIntegrity),
    'Infrastructure plan change integrity is missing or malformed.',
  );
  assert(
    plan.planFingerprint === computePlanFingerprint(plan, key),
    'Infrastructure plan fingerprint does not match bound evidence.',
  );
  assert(
    Array.isArray(plan.changeSummary) &&
      plan.changeSummary.every(isValidChangeSummaryEntry),
    'Infrastructure plan change summary is malformed or exposes before/after values.',
  );
  assert(
    plan.incomplete === false && plan.classification !== 'indeterminate',
    'Infrastructure plan is incomplete or indeterminate and cannot proceed.',
  );
  assert(
    plan.destructive === false &&
      !plan.changeSummary.some((change) => change.changeType === 'Delete'),
    'Infrastructure plan contains destructive resource deletions and is rejected.',
  );
  assert(
    plan.classification !== 'drifted',
    'Infrastructure plan reports unapproved live drift; resolve drift with a fresh reviewed plan.',
  );
  assert(
    ['verified-no-op', 'changed', 'missing'].includes(plan.classification),
    `Unsupported infrastructure plan classification '${String(plan.classification)}'.`,
  );
  if (plan.classification === 'verified-no-op') {
    return {
      valid: true,
      action: 'skip',
      reason:
        'Verified no-op what-if analysis requires no infrastructure provisioning.',
      classification: plan.classification,
      plan,
    };
  }
  return {
    valid: true,
    action: 'provision',
    reason: `Approved infrastructure plan requires provisioning (${plan.classification}).`,
    classification: plan.classification,
    plan,
  };
}

export function compareFreshInfrastructurePlan({ approvedPlan, freshPlan }) {
  assert(
    approvedPlan.planFingerprint === freshPlan.planFingerprint &&
      canonicalJson(planFingerprintPayload(approvedPlan)) ===
        canonicalJson(planFingerprintPayload(freshPlan)),
    'Infrastructure plan changed after approval or live state drifted; rejecting stale plan.',
  );
  return freshPlan;
}

export function createInfrastructurePlanForTarget({
  config,
  app,
  manifest,
  subscriptionId,
  workflowRunId,
  workflowRunAttempt,
  workspaceRoot,
  payload,
  infrastructureChanged = true,
  integrityKey,
}) {
  const binding = buildInfrastructurePlanBinding({
    config,
    app,
    manifest,
    subscriptionId,
    workflowRunId,
    workflowRunAttempt,
    workspaceRoot,
  });
  return createInfrastructurePlan({
    binding,
    payload,
    infrastructureChanged,
    integrityKey,
  });
}

export async function buildInfrastructurePlans({
  manifest,
  context,
  currentMainSha,
  expectedCommitSha,
  subscriptionId,
  workflowRunId,
  workflowRunAttempt,
  workspaceRoot,
  adapter,
  integrityKey,
}) {
  const key = resolveIntegrityKey(integrityKey);
  const trusted = validateTrustedInfrastructureContext({
    manifest,
    context,
    currentMainSha,
  });
  if (expectedCommitSha !== undefined && expectedCommitSha !== '') {
    assert(
      SHA_PATTERN.test(String(expectedCommitSha)) &&
        expectedCommitSha === trusted.manifest.source.sha,
      'Infrastructure plan commit does not match the validated trust routing commit.',
    );
  }
  validateSubscriptionId(subscriptionId);
  validateRunIdentity({ workflowRunId, workflowRunAttempt });
  const config = loadDeploymentConfig(workspaceRoot);
  const selection = getInfrastructureTargets({
    config,
    manifest: trusted.manifest,
  });
  const plans = [];
  for (const app of selection.targets) {
    const binding = buildInfrastructurePlanBinding({
      config,
      app,
      manifest: trusted.manifest,
      subscriptionId,
      workflowRunId,
      workflowRunAttempt,
      workspaceRoot,
    });
    const payload = await adapter.runBicepWhatIf({
      bicep: binding.bicep,
      subscriptionId,
      validationLevel: WHAT_IF_VALIDATION_LEVEL,
    });
    const plan = createInfrastructurePlan({
      binding,
      payload,
      infrastructureChanged: trusted.manifest.infrastructureChanged,
      integrityKey: key,
    });
    plans.push({ app: app.name, plan });
  }
  const rejected = plans.some(
    ({ plan }) =>
      plan.incomplete ||
      plan.destructive ||
      plan.classification === 'indeterminate' ||
      plan.classification === 'drifted',
  );
  const hasChanges = plans.some(
    ({ plan }) =>
      !['verified-no-op', 'indeterminate'].includes(plan.classification),
  );
  return {
    schemaVersion: INFRASTRUCTURE_PLAN_SCHEMA_VERSION,
    kind: INFRASTRUCTURE_PLAN_INDEX_KIND,
    repository: EXPECTED_REPOSITORY,
    workflow: {
      runId: String(workflowRunId),
      runAttempt: String(workflowRunAttempt),
    },
    source: {
      commitSha: trusted.manifest.source.sha,
      baseSha: trusted.manifest.source.baseSha,
      ciRunId: trusted.manifest.workflow.runId,
      ciRunAttempt: trusted.manifest.workflow.runAttempt,
    },
    target: { subscriptionId },
    validationLevel: WHAT_IF_VALIDATION_LEVEL,
    minimumAzureCliVersion: MINIMUM_AZURE_CLI_VERSION,
    targets: plans.map(({ app }) => app),
    skipped: selection.skipped,
    reason: selection.reason,
    plans: plans.map(({ app, plan }) => ({
      app,
      classification: plan.classification,
      incomplete: plan.incomplete,
      destructive: plan.destructive,
      planFingerprint: plan.planFingerprint,
      changeCount: plan.changeSummary.length,
      plan,
    })),
    hasChanges,
    rejected,
  };
}

export async function provisionInfrastructurePlan({
  plan,
  config,
  workspaceRoot,
  expectedApp,
  subscriptionId,
  currentMainSha,
  planRunId,
  adapter,
  integrityKey,
}) {
  const key = resolveIntegrityKey(integrityKey);
  const validated = validateInfrastructurePlan({
    plan,
    config,
    workspaceRoot,
    expected: {
      app: expectedApp,
      subscriptionId,
      currentMainSha,
      planRunId,
    },
    integrityKey: key,
  });
  if (validated.action === 'skip') {
    return {
      status: 'skipped',
      action: 'skip',
      classification: validated.classification,
      reason: validated.reason,
      planFingerprint: plan.planFingerprint,
    };
  }
  const account = await adapter.getAccount({ subscriptionId });
  assert(
    String(account?.subscriptionId ?? '').toLowerCase() ===
      String(subscriptionId).toLowerCase(),
    'Azure account subscription does not match the explicit infrastructure target.',
  );
  const freshPayload = await adapter.runBicepWhatIf({
    bicep: plan.bicep,
    subscriptionId,
    validationLevel: 'Provider',
  });
  const freshPlan = createInfrastructurePlanForTarget({
    config,
    app: getApplication(config, plan.application.name),
    manifest: {
      source: {
        sha: plan.source.commitSha,
        baseSha: plan.source.baseSha,
      },
      workflow: {
        runId: plan.source.ciRunId,
        runAttempt: plan.source.ciRunAttempt,
      },
      infrastructureChanged: true,
    },
    subscriptionId,
    workflowRunId: plan.workflow.runId,
    workflowRunAttempt: plan.workflow.runAttempt,
    workspaceRoot,
    payload: freshPayload,
    infrastructureChanged: true,
    integrityKey: key,
  });
  validateInfrastructurePlan({
    plan: freshPlan,
    config,
    workspaceRoot,
    expected: {
      app: expectedApp,
      subscriptionId,
      currentMainSha,
      planRunId,
    },
    integrityKey: key,
  });
  compareFreshInfrastructurePlan({ approvedPlan: plan, freshPlan });
  await adapter.deployBicep({
    bicep: plan.bicep,
    subscriptionId,
  });
  const resourceGroup = await adapter.showResourceGroup({
    subscriptionId,
    name: plan.application.resourceGroup,
  });
  const swa = await adapter.showStaticWebApp({
    subscriptionId,
    resourceGroup: plan.application.resourceGroup,
    name: plan.application.swaName,
  });
  assert(
    resourceGroup &&
      swa?.skuName === 'Free' &&
      (swa.skuTier ?? 'Free') === 'Free' &&
      swa.stagingEnvironmentPolicy === plan.resource.stagingEnvironmentPolicy,
    'Provisioned infrastructure failed post-provision verification.',
  );
  return {
    status: 'provisioned',
    action: 'provision',
    classification: freshPlan.classification,
    planFingerprint: freshPlan.planFingerprint,
    subscriptionId,
    app: plan.application.name,
    resourceGroup: plan.application.resourceGroup,
    swaName: plan.application.swaName,
    verified: true,
  };
}

function summaryStatus(result) {
  if (result.rejected) {
    return 'rejected/incomplete';
  }
  return result.hasChanges ? 'changes require review' : 'verified no-op';
}

function renderPlanTable(result) {
  const rows = [];
  for (const entry of result.plans) {
    const destructive = entry.destructive ? 'yes' : 'no';
    const incomplete = entry.incomplete ? 'yes' : 'no';
    rows.push(
      `| ${entry.app} | ${entry.classification} | ${entry.changeCount} | ${destructive} | ${incomplete} |`,
    );
  }
  for (const skipped of result.skipped ?? []) {
    rows.push(`| ${skipped.app} | skipped | 0 | no | no |`);
  }
  return rows;
}

function renderChangeSummaries(result) {
  const lines = [];
  for (const entry of result.plans) {
    if (entry.plan.changeSummary.length === 0) {
      continue;
    }
    lines.push(`- ${entry.app}`);
    for (const change of entry.plan.changeSummary) {
      const properties =
        change.propertyPaths.length > 0
          ? ' (' + change.propertyPaths.join(', ') + ')'
          : '';
      lines.push(`  - ${change.changeType}: ${change.resourceId}${properties}`);
    }
  }
  return lines;
}

function renderDiagnostics(result) {
  const lines = [];
  for (const entry of result.plans) {
    if (entry.plan.diagnostics.length === 0) {
      continue;
    }
    lines.push('', `#### Diagnostics (${entry.app})`, '');
    for (const diagnostic of entry.plan.diagnostics) {
      lines.push(`- ${diagnostic}`);
    }
  }
  return lines;
}

export function renderInfrastructureSummary(result) {
  const lines = [
    '### Infrastructure plan 🏗️',
    '',
    `- Commit: \`${result.source.commitSha}\``,
    `- Subscription: \`${result.target.subscriptionId}\``,
    `- Classification: ${summaryStatus(result)}`,
    '',
    '| Application | Classification | Changes | Destructive | Incomplete |',
    '| --- | --- | --- | --- | --- |',
    ...renderPlanTable(result),
  ];
  const changeSummaries = renderChangeSummaries(result);
  if (changeSummaries.length > 0) {
    lines.push('', '#### Redacted change summary', '', ...changeSummaries);
  }
  lines.push(...renderDiagnostics(result));
  return `${lines.join('\n')}\n`;
}

function writeInfrastructureOutputs({ outputDir, summaryFile, result }) {
  mkdirSync(outputDir, { recursive: true });
  for (const entry of result.plans) {
    writeFileSync(
      join(outputDir, `${entry.app}.json`),
      `${JSON.stringify(entry.plan, null, 2)}\n`,
    );
  }
  writeFileSync(
    join(outputDir, 'index.json'),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  const summary = renderInfrastructureSummary(result);
  if (summaryFile) {
    writeFileSync(summaryFile, summary);
  }
  return summary;
}

function readPlanFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

async function runCheckCli() {
  const version = await createCliOnboardingAdapter().getAzureCliVersion();
  const supported = assertSupportedAzureCliVersion(version);
  process.stdout.write(
    `${JSON.stringify({ supported: true, version: supported, minimum: MINIMUM_AZURE_CLI_VERSION })}\n`,
  );
}

async function handlePlanMode(options) {
  const result = await buildInfrastructurePlans({
    manifest: readPlanFile(options.manifest),
    context: readPlanFile(options.contextFile),
    currentMainSha: options.currentMainSha,
    expectedCommitSha: options.commitSha,
    subscriptionId: options.subscription,
    workflowRunId: options.workflowRunId ?? process.env.GITHUB_RUN_ID,
    workflowRunAttempt:
      options.workflowRunAttempt ?? process.env.GITHUB_RUN_ATTEMPT,
    workspaceRoot: options.workspaceRoot ?? process.cwd(),
    adapter: createCliOnboardingAdapter(),
    integrityKey: readPlanIntegrityKeyFromEnvironment(),
  });
  const summary = writeInfrastructureOutputs({
    outputDir: options.outputDir,
    summaryFile: options.summaryFile,
    result,
  });
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  if (options.githubOutput) {
    appendFileSync(
      options.githubOutput,
      formatGithubOutput({
        has_changes: result.hasChanges ? 'true' : 'false',
        rejected: result.rejected ? 'true' : 'false',
        targets: JSON.stringify(result.targets),
        commit_sha: result.source.commitSha,
      }),
    );
  }
  process.stdout.write(`${JSON.stringify({ ...result, summary })}\n`);
  if (result.rejected) {
    process.exitCode = 1;
  }
}

function handleValidateMode(options) {
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const config = loadDeploymentConfig(workspaceRoot);
  const plan = readPlanFile(options.planFile);
  const result = validateInfrastructurePlan({
    plan,
    config,
    workspaceRoot,
    expected: {
      app: options.app,
      subscriptionId: options.subscription,
      currentMainSha: options.currentMainSha,
      planRunId: options.planRunId,
    },
    integrityKey: readPlanIntegrityKeyFromEnvironment(),
  });
  if (options.githubOutput) {
    appendFileSync(
      options.githubOutput,
      formatGithubOutput({
        action: result.action,
        classification: result.classification,
        app: plan.application.name,
        commit_sha: plan.source.commitSha,
        plan_run_id: plan.workflow.runId,
      }),
    );
  }
  const summary = `### Infrastructure plan validation\n\n- App: ${plan.application.name}\n- Commit: \`${plan.source.commitSha}\`\n- Classification: ${result.classification}\n- Action: ${result.action}\n- Reason: ${result.reason}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

async function handleProvisionMode(options) {
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const config = loadDeploymentConfig(workspaceRoot);
  const plan = readPlanFile(options.planFile);
  const result = await provisionInfrastructurePlan({
    plan,
    config,
    workspaceRoot,
    expectedApp: options.app,
    subscriptionId: options.subscription,
    currentMainSha: options.currentMainSha,
    planRunId: options.planRunId,
    adapter: createCliOnboardingAdapter(),
    integrityKey: readPlanIntegrityKeyFromEnvironment(),
  });
  if (options.githubOutput) {
    appendFileSync(
      options.githubOutput,
      formatGithubOutput({
        status: result.status,
        action: result.action,
        classification: result.classification,
        app: result.app ?? plan.application.name,
        plan_fingerprint: result.planFingerprint,
      }),
    );
  }
  const summary = `### Infrastructure provisioning\n\n- Status: ${result.status}\n- App: ${result.app ?? plan.application.name}\n- Classification: ${result.classification}\n- Verified: ${result.verified === true ? 'yes' : 'n/a'}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

async function runCli(argv) {
  const { mode, options } = parseModeArgs(argv);
  switch (mode) {
    case 'check-cli':
      await runCheckCli();
      return;
    case 'plan':
      await handlePlanMode(options);
      return;
    case 'validate':
      handleValidateMode(options);
      return;
    case 'provision':
      await handleProvisionMode(options);
      return;
    default:
      throw new Error(`Unknown infrastructure mode: ${String(mode)}`);
  }
}

runCliMain(import.meta.url, runCli);
