#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseFlags, runCliMain } from './cli-args.mjs';
import {
  normalizeExpectedScenarios,
  readOptionalJsonEvidence,
  walkRegularFiles,
} from './evidence-files.mjs';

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

export function inspectPlaywrightJson(filePath) {
  const evidence = readOptionalJsonEvidence(filePath, 'Playwright JSON');
  if (evidence.status !== 'present') {
    return {
      status: evidence.status,
      passed: 0,
      failed: 0,
      skipped: 0,
    };
  }
  const parsed = evidence.value;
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

export function inspectExpectedCoverage(filePath) {
  const evidence = readOptionalJsonEvidence(filePath, 'expected coverage');
  if (evidence.status !== 'present') {
    return { status: evidence.status, scenarios: 0 };
  }
  const scenarios = normalizeExpectedScenarios(evidence.value);
  return scenarios === null
    ? { status: 'malformed', scenarios: 0 }
    : { status: 'present', scenarios: scenarios.length };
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
