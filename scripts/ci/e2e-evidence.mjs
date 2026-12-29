#!/usr/bin/env node
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { parseFlags, runCliMain } from './cli-args.mjs';

const PROJECT_PATTERN = /^[A-Za-z0-9_./@-]+$/;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

export function assertValidProject(project) {
  assert(
    typeof project === 'string' &&
      project.length > 0 &&
      PROJECT_PATTERN.test(project) &&
      !project.startsWith('/') &&
      !project.split('/').includes('..'),
    `Invalid project name: ${String(project)}`,
  );
}

function walkRegularFiles(rootDir, relativePrefix = '') {
  if (!existsSync(rootDir)) {
    return [];
  }
  const files = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = join(rootDir, entry.name);
    const relPath = relativePrefix
      ? `${relativePrefix}/${entry.name}`
      : entry.name;
    const stat = lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Unsafe symlink in E2E evidence: ${relPath}`);
    }
    if (stat.isDirectory()) {
      files.push(...walkRegularFiles(fullPath, relPath));
    } else if (stat.isFile()) {
      files.push({ relPath, fullPath, size: stat.size });
    } else {
      throw new Error(`Non-regular file in E2E evidence: ${relPath}`);
    }
  }
  return files;
}

export function inspectPlaywrightJson(filePath) {
  if (!existsSync(filePath)) {
    return { status: 'absent', passed: 0, failed: 0, skipped: 0 };
  }
  const stat = lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Unsafe Playwright JSON path: ${filePath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return { status: 'malformed', passed: 0, failed: 0, skipped: 0 };
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.suites)) {
    return { status: 'malformed', passed: 0, failed: 0, skipped: 0 };
  }
  const stats = parsed.stats ?? {};
  return {
    status: 'present',
    passed: Number(stats.expected ?? 0),
    failed: Number(stats.unexpected ?? 0),
    skipped: Number(stats.skipped ?? 0),
  };
}

function isExpectedScenario(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof value.platform === 'string' &&
    value.platform.trim().length > 0 &&
    typeof value.app === 'string' &&
    value.app.trim().length > 0 &&
    typeof value.device === 'string' &&
    value.device.trim().length > 0 &&
    typeof value.state === 'string' &&
    value.state.trim().length > 0
  );
}

export function inspectExpectedCoverage(filePath) {
  if (!existsSync(filePath)) {
    return { status: 'absent', scenarios: 0 };
  }
  const stat = lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Unsafe expected coverage path: ${filePath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return { status: 'malformed', scenarios: 0 };
  }
  const scenarios = Array.isArray(parsed) ? parsed : parsed?.expected;
  if (
    !Array.isArray(scenarios) ||
    !scenarios.every((scenario) => isExpectedScenario(scenario))
  ) {
    return { status: 'malformed', scenarios: 0 };
  }
  return { status: 'present', scenarios: scenarios.length };
}

export function stageProjectE2eEvidence({
  workspaceRoot = process.cwd(),
  project,
  sha = null,
  runId = null,
  runAttempt = null,
  e2eOutcome = 'unknown',
}) {
  assertValidProject(project);
  const evidenceDir = resolve(workspaceRoot, 'dist', 'e2e-evidence', project);
  mkdirSync(evidenceDir, { recursive: true });

  const allFiles = walkRegularFiles(evidenceDir);
  const screenshots = allFiles.filter(
    (file) =>
      file.relPath.startsWith('screenshots/') &&
      /\.(png|jpg|jpeg|webp)$/i.test(file.relPath),
  );
  const traces = allFiles.filter((file) => file.relPath.startsWith('traces/'));
  const playwright = inspectPlaywrightJson(
    join(evidenceDir, 'playwright-results.json'),
  );
  const expectedCoverage = inspectExpectedCoverage(
    join(evidenceDir, 'expected-coverage.json'),
  );

  const summary = {
    schemaVersion: 1,
    project,
    sha,
    runId,
    runAttempt,
    e2eOutcome,
    playwright,
    screenshots: screenshots.map((file) => file.relPath).sort(),
    screenshotCount: screenshots.length,
    traceCount: traces.length,
    expectedCoveragePresent: expectedCoverage.status === 'present',
    expectedCoverage,
  };

  writeFileSync(
    join(evidenceDir, 'evidence-summary.json'),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  return summary;
}

export function evaluateGateResults({
  unitResult,
  e2eResult,
  ciE2eProjects = [],
}) {
  const unitOk = unitResult === 'success';
  const hasE2eProjects =
    Array.isArray(ciE2eProjects) && ciE2eProjects.length > 0;
  const e2eOk = hasE2eProjects
    ? e2eResult === 'success'
    : e2eResult === 'success' || e2eResult === 'skipped';

  return {
    passed: unitOk && e2eOk,
    unitResult,
    e2eResult,
    hasE2eProjects,
  };
}

function runCli(argv) {
  const [command, ...rest] = argv;
  const options = parseFlags(rest);
  if (command === 'stage') {
    const summary = stageProjectE2eEvidence({
      workspaceRoot: options.workspaceRoot ?? process.cwd(),
      project: options.project,
      sha: options.sha ?? null,
      runId: options.runId ?? null,
      runAttempt: options.runAttempt ?? null,
      e2eOutcome: options.e2eOutcome ?? 'unknown',
    });
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    return;
  }
  if (command === 'gate') {
    const ciE2eProjects = options.ciE2eProjects
      ? JSON.parse(options.ciE2eProjects)
      : [];
    const verdict = evaluateGateResults({
      unitResult: options.unitResult,
      e2eResult: options.e2eResult,
      ciE2eProjects,
    });
    process.stdout.write(`${JSON.stringify(verdict)}\n`);
    if (!verdict.passed) {
      process.exitCode = 1;
    }
    return;
  }
  throw new Error(`Unsupported command: ${String(command)}`);
}

runCliMain(import.meta.url, runCli);
