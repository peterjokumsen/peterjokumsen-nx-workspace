import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const StatusPassed = 'passed';
export const StatusInvalid = 'invalid';
export const StatusBlocked = 'blocked';
export const StatusUnavailable = 'unavailable';
export const StatusGateFailed = 'gate-failed';

export const ExitSuccess = 0;
export const ExitInvalid = 1;
export const ExitBlocked = 2;
export const ExitUnavailable = 3;
export const ExitGateFailed = 4;

const SupportedHostUrl = 'https://sonarcloud.io';
const ShaPattern = /^[a-f0-9]{40}$/;
const Sha256Pattern = /^[a-f0-9]{64}$/;
const ProjectKeyPattern = /^[A-Za-z0-9_.:-]+$/;
const AllowedFindingTypes = new Set([
  'BUG',
  'VULNERABILITY',
  'CODE_SMELL',
  'SECURITY_HOTSPOT',
]);

export function exitCodeForStatus(status) {
  switch (status) {
    case StatusPassed:
      return ExitSuccess;
    case StatusInvalid:
      return ExitInvalid;
    case StatusBlocked:
      return ExitBlocked;
    case StatusUnavailable:
      return ExitUnavailable;
    case StatusGateFailed:
      return ExitGateFailed;
    default:
      return ExitUnavailable;
  }
}

export function statusRank(status) {
  switch (status) {
    case StatusInvalid:
      return 1;
    case StatusBlocked:
      return 2;
    case StatusUnavailable:
      return 3;
    case StatusGateFailed:
      return 4;
    case StatusPassed:
      return 100;
    default:
      return 0;
  }
}

export function parseProperties(content) {
  const properties = {};
  const lines = String(content ?? '').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) {
      continue;
    }
    const separator = line.indexOf('=');
    if (separator === -1) {
      throw new Error(`line ${index + 1}: expected key=value`);
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!key) {
      throw new Error(`line ${index + 1}: empty property key`);
    }
    if (Object.hasOwn(properties, key)) {
      throw new Error(`line ${index + 1}: duplicate property ${key}`);
    }
    properties[key] = value;
  }
  return properties;
}

export function loadCiConfig(repoRoot) {
  const root = resolve(repoRoot);
  const properties = parseProperties(
    readFileSync(join(root, 'sonar-project.properties'), 'utf8'),
  );
  const projectKey = String(properties['sonar.projectKey'] ?? '').trim();
  const organization = String(properties['sonar.organization'] ?? '').trim();
  const hostUrl = String(
    properties['sonar.host.url'] ?? SupportedHostUrl,
  ).trim();
  if (!ProjectKeyPattern.test(projectKey)) {
    throw new Error('sonar.projectKey is missing or invalid');
  }
  if (!ProjectKeyPattern.test(organization)) {
    throw new Error('sonar.organization is missing or invalid');
  }
  if (hostUrl !== SupportedHostUrl) {
    throw new Error(`sonar.host.url must be ${SupportedHostUrl}`);
  }
  const coverageReportPaths = String(
    properties['sonar.javascript.lcov.reportPaths'] ?? '',
  )
    .split(',')
    .map((path) => path.trim())
    .filter(Boolean);
  return {
    projectKey,
    organization,
    hostUrl,
    coverageReportPaths,
  };
}

export function normalizeSha(value) {
  const sha = String(value ?? '')
    .trim()
    .toLowerCase();
  return ShaPattern.test(sha)
    ? { value: sha, valid: true }
    : { value: '', valid: false };
}

export function parseReportTask(data) {
  const properties = parseProperties(data);
  const metadata = {
    projectKey: properties.projectKey ?? '',
    serverUrl: properties.serverUrl ?? '',
    dashboardUrl: properties.dashboardUrl ?? '',
    ceTaskId: properties.ceTaskId ?? '',
    ceTaskUrl: properties.ceTaskUrl ?? '',
  };
  if (!metadata.projectKey || !metadata.serverUrl || !metadata.ceTaskId) {
    throw new Error(
      'report-task metadata is missing project/server/task fields',
    );
  }
  if (!/^[A-Za-z0-9_-]+$/.test(metadata.ceTaskId)) {
    throw new Error('report-task metadata contains an invalid task ID');
  }
  return metadata;
}

function parseSonarUrl(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} ${JSON.stringify(value)} is invalid`);
  }
  if (url.protocol !== 'https:' || url.host !== 'sonarcloud.io') {
    throw new Error(
      `${label} ${JSON.stringify(value)} is not ${SupportedHostUrl}`,
    );
  }
  return url;
}

function validatePushDashboardBranch(branch, pullRequest, baseRef) {
  if (branch && branch !== baseRef) {
    throw new Error(
      `scanner metadata dashboard branch ${JSON.stringify(branch)} does not match target ${JSON.stringify(baseRef)}`,
    );
  }
  if (pullRequest) {
    throw new Error(
      'scanner metadata dashboard unexpectedly targets a pull request',
    );
  }
}

function validatePullRequestDashboardBranch(
  branch,
  pullRequest,
  { baseRef, headRef, prNumber },
) {
  if (pullRequest && pullRequest !== String(prNumber)) {
    throw new Error(
      `scanner metadata dashboard pull request ${JSON.stringify(pullRequest)} does not match ${JSON.stringify(String(prNumber))}`,
    );
  }
  if (branch && branch !== headRef && branch !== baseRef) {
    throw new Error(
      `scanner metadata dashboard branch ${JSON.stringify(branch)} does not match PR branches`,
    );
  }
}

function validateDashboardMetadata(dashboardUrl, config, context) {
  if (!dashboardUrl) {
    return;
  }
  const dashboard = parseSonarUrl(
    dashboardUrl,
    'scanner metadata dashboardUrl',
  );
  if (dashboard.searchParams.get('id') !== config.projectKey) {
    throw new Error(
      `scanner metadata dashboard project does not match ${JSON.stringify(config.projectKey)}`,
    );
  }
  const branch = dashboard.searchParams.get('branch');
  const pullRequest = dashboard.searchParams.get('pullRequest');
  if (context.event === 'push') {
    validatePushDashboardBranch(branch, pullRequest, context.baseRef);
  } else {
    validatePullRequestDashboardBranch(branch, pullRequest, context);
  }
}

export function validateScannerMetadata(metadata, config, context) {
  if (metadata.projectKey !== config.projectKey) {
    throw new Error(
      `scanner metadata projectKey ${JSON.stringify(metadata.projectKey)} does not match ${JSON.stringify(config.projectKey)}`,
    );
  }
  parseSonarUrl(metadata.serverUrl, 'scanner metadata serverUrl');
  validateDashboardMetadata(metadata.dashboardUrl, config, context);
}

export function validateCoverageSummary(coverage, config) {
  if (coverage?.schemaVersion !== 1) {
    throw new Error('coverage summary schemaVersion must be 1');
  }
  if (coverage.scope !== 'full') {
    throw new Error('full-scope coverage is required');
  }
  if (!Array.isArray(coverage.reports) || coverage.reports.length === 0) {
    throw new Error('coverage summary reports are missing');
  }
  const paths = new Set();
  for (const report of coverage.reports) {
    if (
      report?.status !== 'available' ||
      !Number.isInteger(report.bytes) ||
      report.bytes <= 0 ||
      !Sha256Pattern.test(String(report.sha256 ?? ''))
    ) {
      throw new Error(
        `coverage report ${report?.path ?? '<unknown>'} is unavailable or has an invalid digest`,
      );
    }
    if (typeof report.path !== 'string' || !report.path) {
      throw new Error('coverage report path is missing');
    }
    if (paths.has(report.path)) {
      throw new Error(`duplicate coverage report path ${report.path}`);
    }
    paths.add(report.path);
  }
  for (const required of config.coverageReportPaths ?? []) {
    if (!paths.has(required)) {
      throw new Error(`configured coverage report ${required} is missing`);
    }
  }
}

export function normalizeGateStatus(rawStatus) {
  const value = String(rawStatus ?? '')
    .trim()
    .toUpperCase();
  switch (value) {
    case 'OK':
      return 'passed';
    case 'ERROR':
      return 'failed';
    case 'WARN':
      return 'warning';
    default:
      throw new Error(
        `unknown quality gate status ${JSON.stringify(rawStatus)}`,
      );
  }
}

function normalizeImpacts(raw) {
  const impacts = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const softwareQuality = String(item?.softwareQuality ?? '').trim();
    const severity = String(item?.severity ?? '').trim();
    if (softwareQuality && severity) {
      impacts.push({ softwareQuality, severity });
    }
  }
  return impacts;
}

function safeFindingPath(path) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    !path.split('/').includes('..')
  );
}

function findingLink(hostUrl, projectKey, target, issueKey) {
  const query = new URLSearchParams();
  query.set('id', projectKey);
  query.set('issues', issueKey);
  if (target.pullRequest) {
    query.set('pullRequest', String(target.pullRequest));
  } else {
    query.set('branch', target.branch);
  }
  return `${hostUrl}/project/issues?${query.toString()}`;
}

function normalizeFinding(issue, config, target, seen) {
  const key = String(issue?.key ?? '').trim();
  if (!key) {
    throw new Error('issue is missing key');
  }
  if (seen.has(key)) {
    throw new Error(`duplicate issue key ${JSON.stringify(key)}`);
  }
  seen.add(key);
  if (issue.project !== config.projectKey) {
    throw new Error(
      `issue ${key} project ${JSON.stringify(issue.project)} does not match ${JSON.stringify(config.projectKey)}`,
    );
  }
  const prefix = `${config.projectKey}:`;
  if (
    typeof issue.component !== 'string' ||
    !issue.component.startsWith(prefix)
  ) {
    throw new Error(
      `issue ${key} component ${JSON.stringify(issue.component)} is outside project ${JSON.stringify(config.projectKey)}`,
    );
  }
  const file = issue.component.slice(prefix.length);
  if (!safeFindingPath(file)) {
    throw new Error(
      `issue ${key} has unsafe component path ${JSON.stringify(issue.component)}`,
    );
  }
  const rule = String(issue.rule ?? '').trim();
  const severity = String(issue.severity ?? '').trim();
  const message = String(issue.message ?? '').trim();
  if (!rule || !AllowedFindingTypes.has(issue.type) || !severity || !message) {
    throw new Error(`issue ${key} is missing rule/type/severity/message`);
  }
  const lineValue = Number(issue.line ?? 0);
  if (!Number.isInteger(lineValue) || lineValue < 0) {
    throw new Error(`issue ${key} has invalid line ${issue.line}`);
  }
  const finding = {
    key,
    rule,
    type: issue.type,
    severity,
    file,
    line: lineValue > 0 ? lineValue : null,
    message,
    link: findingLink(config.hostUrl, config.projectKey, target, key),
  };
  const impacts = normalizeImpacts(issue.impacts);
  if (impacts.length > 0) {
    finding.impacts = impacts;
  }
  return finding;
}

export function normalizeFindings(issues, config, target) {
  const seen = new Set();
  const findings = (Array.isArray(issues) ? issues : []).map((issue) =>
    normalizeFinding(issue, config, target, seen),
  );
  findings.sort((left, right) => {
    if (left.file !== right.file) return left.file < right.file ? -1 : 1;
    if ((left.line ?? 0) !== (right.line ?? 0)) {
      return (left.line ?? 0) - (right.line ?? 0);
    }
    if (left.rule !== right.rule) return left.rule < right.rule ? -1 : 1;
    if (left.key !== right.key) return left.key < right.key ? -1 : 1;
    return 0;
  });
  return findings;
}

const tokenAssignmentPattern =
  /\b(token|password|login|secret|apikey|api_key)\s*[=:]\s*[^\s&"']+/gi;
const authorizationPattern =
  /(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/gi;

export function redactSecrets(value, token) {
  let output = String(value ?? '');
  const secret = String(token ?? '').trim();
  if (secret) {
    output = output.split(secret).join('[redacted]');
  }
  output = output.replace(tokenAssignmentPattern, '$1=[redacted]');
  output = output.replace(authorizationPattern, '$1[redacted]');
  return output;
}

export function parseScannerContext(context) {
  const values = new Map();
  for (const rawLine of String(context ?? '').split(/\r?\n/)) {
    let line = rawLine.trim();
    if (line.startsWith('-')) {
      line = line.slice(1).trim();
    }
    const separator = line.indexOf('=');
    if (separator <= 0) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    if (!key.startsWith('sonar.')) {
      continue;
    }
    const value = line.slice(separator + 1).trim();
    const existing = values.get(key);
    if (existing !== undefined && existing !== value) {
      throw new Error(`scanner context contains conflicting values for ${key}`);
    }
    values.set(key, value);
  }
  return values;
}

export function scannerContextValue(context, key) {
  const values = parseScannerContext(context);
  return values.has(key) ? values.get(key) : '';
}

export function validateTaskTarget(task, expected) {
  if (task.id !== expected.taskId) {
    throw new Error(
      `Compute Engine task id ${JSON.stringify(task.id)} does not match submitted task ${JSON.stringify(expected.taskId)}`,
    );
  }
  if (task.componentKey !== expected.config.projectKey) {
    throw new Error(
      `Compute Engine task project ${JSON.stringify(task.componentKey)} does not match ${JSON.stringify(expected.config.projectKey)}`,
    );
  }
  if (task.type && task.type !== 'REPORT') {
    throw new Error(
      `Compute Engine task type ${JSON.stringify(task.type)} is not REPORT`,
    );
  }
  const pullRequest = String(task.pullRequest ?? '').trim();
  if (expected.event === 'pull_request') {
    if (pullRequest !== String(expected.prNumber)) {
      throw new Error(
        `Compute Engine task pullRequest ${JSON.stringify(pullRequest)} does not match expected ${JSON.stringify(String(expected.prNumber))}`,
      );
    }
  } else {
    if (pullRequest) {
      throw new Error(
        `push analysis Compute Engine task unexpectedly targets pull request ${JSON.stringify(pullRequest)}`,
      );
    }
    const branch = String(task.branch ?? '').trim();
    if (branch && branch !== expected.baseRef) {
      throw new Error(
        `push analysis Compute Engine task branch ${JSON.stringify(branch)} does not match ${JSON.stringify(expected.baseRef)}`,
      );
    }
  }
}
