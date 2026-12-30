#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { parseFlags, runCliMain } from '../ci/cli-args.mjs';
import {
  assertSafeRelativePath,
  discoverJestProjects,
} from '../ci/coverage-projects.mjs';

export const COVERAGE_SUMMARY_SCHEMA_VERSION = 1;
export const DEFAULT_OUTPUT_PATH = 'coverage/sonar/lcov.info';
export const DEFAULT_SUMMARY_PATH = 'coverage/sonar/coverage-summary.json';

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function normalizePath(value) {
  return String(value).replaceAll('\\', '/');
}

function trimTrailingSlashes(value) {
  let normalized = value;
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

export function parseLcov(data) {
  const lines = String(data ?? '')
    .replaceAll('\r\n', '\n')
    .split('\n');
  let sources = 0;
  let lineRecords = 0;
  let ends = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('SF:')) {
      if (!line.slice(3).trim()) {
        throw new Error('LCOV contains an empty SF source entry');
      }
      sources += 1;
    } else if (line.startsWith('DA:')) {
      if (!line.slice(3).trim()) {
        throw new Error('LCOV contains an empty DA record');
      }
      lineRecords += 1;
    } else if (line === 'end_of_record') {
      ends += 1;
    }
  }
  if (sources === 0 || lineRecords === 0) {
    throw new Error('LCOV report contains no source/line coverage records');
  }
  if (ends === 0 || ends !== sources) {
    throw new Error(
      'LCOV report is incomplete: mismatched end_of_record markers',
    );
  }
  return { sources, lineRecords };
}

function rewriteLcovSourceLine(line, prefix) {
  if (!line.startsWith('SF:')) {
    return line;
  }
  let source = line.slice(3).trim().replaceAll('\\', '/');
  if (!source) {
    return line;
  }
  if (source.startsWith('./')) {
    source = source.slice(2);
  }
  if (source.split('/').includes('..') || source.startsWith('/')) {
    throw new Error(`LCOV contains an unsafe source path: ${source}`);
  }
  if (source !== prefix && !source.startsWith(`${prefix}/`)) {
    source = `${prefix}/${source}`;
  }
  return `SF:${source}`;
}

function prefixLcovSources(data, projectRoot) {
  const prefix = trimTrailingSlashes(normalizePath(projectRoot));
  const lines = String(data)
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((line) => rewriteLcovSourceLine(line, prefix));
  return Buffer.from(lines.join('\n'), 'utf8');
}

export function validateLcovSourcePaths(data, workspaceRoot) {
  const root = resolve(workspaceRoot);
  const sawSource = { value: false };
  for (const rawLine of String(data ?? '')
    .replaceAll('\r\n', '\n')
    .split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('SF:')) {
      continue;
    }
    sawSource.value = true;
    const source = normalizePath(line.slice(3).trim());
    if (!source || source.startsWith('/') || source.split('/').includes('..')) {
      throw new Error(`LCOV contains an unsafe source path: ${source}`);
    }
    const absolutePath = resolve(root, source);
    const relativePath = absolutePath.startsWith(`${root}${sep}`)
      ? absolutePath.slice(root.length + 1)
      : '';
    if (!relativePath) {
      throw new Error(`LCOV source path escapes the workspace: ${source}`);
    }
    if (!existsSync(absolutePath)) {
      throw new Error(`LCOV source path is missing: ${source}`);
    }
    const info = lstatSync(absolutePath);
    if (!info.isFile()) {
      throw new Error(`LCOV source path is not a regular file: ${source}`);
    }
  }
  if (!sawSource.value) {
    throw new Error('LCOV report contains no source entries');
  }
}

function inspectReport(root, reportPath, startedMs) {
  const absolutePath = resolve(root, reportPath);
  const report = {
    language: 'javascript',
    path: normalizePath(reportPath),
    status: 'missing',
    bytes: 0,
    sha256: '',
  };
  if (!existsSync(absolutePath)) {
    return { report, data: null, problem: `${report.path} is missing` };
  }
  const info = statSync(absolutePath);
  if (!info.isFile()) {
    report.status = 'invalid';
    return { report, data: null, problem: `${report.path} is not a file` };
  }
  report.bytes = info.size;
  if (info.mtimeMs < startedMs - 1000) {
    report.status = 'stale';
    return {
      report,
      data: null,
      problem: `${report.path} is stale (older than this coverage run)`,
    };
  }
  if (info.size === 0) {
    report.status = 'invalid';
    return { report, data: null, problem: `${report.path} is empty` };
  }
  const data = readFileSync(absolutePath);
  try {
    parseLcov(data);
  } catch (error) {
    report.status = 'invalid';
    return {
      report,
      data: null,
      problem: `${report.path} is invalid: ${error.message}`,
    };
  }
  report.status = 'available';
  report.bytes = data.length;
  report.sha256 = sha256(data);
  return { report, data, problem: null };
}

export function defaultRunTests({
  workspaceRoot,
  projects,
  stdio = 'inherit',
  timeoutMs,
}) {
  const pnpmCommand = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const result = spawnSync(
    pnpmCommand,
    [
      'exec',
      'nx',
      'run-many',
      `--target=test`,
      `--projects=${projects.join(',')}`,
      '--configuration=ci',
      '--parallel=5',
      '--skip-nx-cache',
    ],
    {
      cwd: workspaceRoot,
      env: {
        ...process.env,
        NX_OUTPUT_STYLE: process.env.NX_OUTPUT_STYLE ?? 'static',
      },
      stdio,
      timeout: timeoutMs > 0 ? timeoutMs : undefined,
    },
  );
  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') {
      throw new Error(`Coverage test command timed out after ${timeoutMs}ms`);
    }
    throw new Error(
      `Coverage test command failed to start: ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `Coverage test command exited with status ${result.status ?? 'unknown'}`,
    );
  }
}

function missingReport(expectedPath, testsFailed) {
  return {
    report: {
      language: 'javascript',
      path: expectedPath,
      status: 'missing',
      bytes: 0,
      sha256: '',
    },
    data: null,
    problem: testsFailed
      ? `${expectedPath} was not produced because coverage tests failed`
      : null,
  };
}

function inspectProjectReport({
  root,
  project,
  coverageRoot,
  startedMs,
  testsFailed,
}) {
  const expectedPath = normalizePath(
    join(coverageRoot, project.projectRoot, 'lcov.info'),
  );
  if (testsFailed) {
    return missingReport(expectedPath, true);
  }
  const inspected = inspectReport(root, expectedPath, startedMs);
  if (!inspected.data) {
    return inspected;
  }
  try {
    const data = prefixLcovSources(inspected.data, project.projectRoot);
    validateLcovSourcePaths(data, root);
    return { ...inspected, data };
  } catch (error) {
    return {
      report: {
        ...inspected.report,
        status: 'invalid',
        bytes: 0,
        sha256: '',
      },
      data: null,
      problem: `${inspected.report.path} is invalid: ${error.message}`,
    };
  }
}

function collectProjectReports({
  root,
  projects,
  coverageRoot,
  startedMs,
  testsFailed,
  problems,
}) {
  const projectReports = [];
  const projectData = [];
  for (const project of projects) {
    const inspected = inspectProjectReport({
      root,
      project,
      coverageRoot,
      startedMs,
      testsFailed,
    });
    if (inspected.problem) {
      problems.push(inspected.problem);
    }
    projectReports.push({ ...inspected.report, project: project.project });
    if (inspected.data) {
      projectData.push({
        project: project.project,
        data: inspected.data,
      });
    }
  }
  return { projectReports, projectData };
}

function writeMergedReport({
  root,
  outputPath,
  projectReports,
  projectData,
  reports,
  problems,
}) {
  const allAvailable =
    projectReports.length > 0 &&
    projectReports.every((report) => report.status === 'available');
  if (!allAvailable) {
    return null;
  }
  const mergedData = Buffer.from(
    projectData
      .map((entry) => `${entry.data.toString('utf8').trimEnd()}\n`)
      .join(''),
    'utf8',
  );
  const mergedAbsolutePath = resolve(root, outputPath);
  mkdirSync(dirname(mergedAbsolutePath), { recursive: true });
  try {
    parseLcov(mergedData);
    validateLcovSourcePaths(mergedData, root);
    writeFileSync(mergedAbsolutePath, mergedData);
    const mergedInfo = statSync(mergedAbsolutePath);
    const normalizedOutputPath = normalizePath(outputPath);
    const mergedReport = {
      language: 'javascript',
      path: normalizedOutputPath,
      status: 'available',
      bytes: mergedData.length,
      sha256: sha256(mergedData),
    };
    reports.push(mergedReport);
    if (mergedInfo.size !== mergedData.length) {
      problems.push(`${normalizedOutputPath} was not written completely`);
    }
    return mergedReport;
  } catch (error) {
    problems.push(`Merged LCOV report is invalid: ${error.message}`);
    rmSync(mergedAbsolutePath, { force: true });
    return null;
  }
}

function computeCoverageScope({ problems, mergedReport, reports }) {
  const availableCount = reports.filter(
    (report) => report.status === 'available',
  ).length;
  if (
    problems.length === 0 &&
    mergedReport &&
    availableCount === reports.length
  ) {
    return 'full';
  }
  return availableCount > 0 ? 'partial' : 'unavailable';
}

export function prepareCoverage({
  workspaceRoot = process.cwd(),
  coverageRoot = 'coverage',
  outputPath = DEFAULT_OUTPUT_PATH,
  summaryPath = DEFAULT_SUMMARY_PATH,
  runTests = defaultRunTests,
  timeoutMs,
  now = () => new Date(),
  logger = console,
} = {}) {
  const root = resolve(workspaceRoot);
  assertSafeRelativePath(
    normalizePath(coverageRoot),
    'Coverage root directory',
  );
  assertSafeRelativePath(normalizePath(outputPath), 'Coverage output path');
  assertSafeRelativePath(normalizePath(summaryPath), 'Coverage summary path');

  const projects = discoverJestProjects(root);
  if (projects.length === 0) {
    throw new Error('No Nx Jest projects were discovered for coverage.');
  }

  rmSync(resolve(root, coverageRoot), { recursive: true, force: true });
  const startedAt = now();
  const startedMs = Date.now();
  const problems = [];
  let testsFailed = false;
  try {
    runTests({
      workspaceRoot: root,
      projects: projects.map((project) => project.project),
      coverageRoot: normalizePath(coverageRoot),
      timeoutMs,
    });
  } catch (error) {
    testsFailed = true;
    problems.push(error instanceof Error ? error.message : String(error));
    logger.error(`Coverage tests failed: ${problems.at(-1)}`);
  }

  const { projectReports, projectData } = collectProjectReports({
    root,
    projects,
    coverageRoot,
    startedMs,
    testsFailed,
    problems,
  });
  const reports = projectReports.map(({ project, ...report }) => ({
    ...report,
    project,
  }));
  const mergedReport = writeMergedReport({
    root,
    outputPath,
    projectReports,
    projectData,
    reports,
    problems,
  });
  const result = {
    schemaVersion: COVERAGE_SUMMARY_SCHEMA_VERSION,
    scope: computeCoverageScope({ problems, mergedReport, reports }),
    generatedAt: startedAt.toISOString(),
    workspaceRoot: root,
    coverageRoot: normalizePath(coverageRoot),
    outputPath: mergedReport?.path ?? null,
    projects: projects.map((project) => project.project),
    reports,
    problems,
  };

  const summaryAbsolutePath = resolve(root, summaryPath);
  mkdirSync(dirname(summaryAbsolutePath), { recursive: true });
  writeFileSync(summaryAbsolutePath, `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

function runCli(argv) {
  const options = parseFlags(argv);
  const result = prepareCoverage({
    workspaceRoot: options.workspaceRoot ?? process.cwd(),
    coverageRoot: options.coverageRoot ?? 'coverage',
    outputPath: options.output ?? DEFAULT_OUTPUT_PATH,
    summaryPath: options.summary ?? DEFAULT_SUMMARY_PATH,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.scope !== 'full') {
    console.error(
      `Full-scope coverage unavailable: ${result.problems.join('; ')}`,
    );
    process.exitCode = 1;
  }
}

runCliMain(import.meta.url, runCli);
