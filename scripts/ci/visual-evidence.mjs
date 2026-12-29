#!/usr/bin/env node
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseJsonProjectList } from './affected-manifest.mjs';
import { parseFlags, runCliMain } from './cli-args.mjs';
import {
  normalizeExpectedScenarios,
  readOptionalJsonEvidence,
  walkRegularFiles,
} from './evidence-files.mjs';

const ARTIFACT_PREFIX = 'e2e-evidence-';
const COMMIT_SHA_PATTERN = /^[a-f\d]{40}$/;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function normalizePositiveInteger(value, label) {
  const text = String(value).trim();
  assert(
    /^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text)),
    `${label} must be a positive integer.`,
  );
  return Number(text);
}

export function normalizeVisualProvenance({
  sha = null,
  runId = null,
  runAttempt = null,
} = {}) {
  const values = [sha, runId, runAttempt].map((value) =>
    value === null || value === undefined ? '' : String(value).trim(),
  );
  if (values.every((value) => value === '')) {
    return null;
  }
  assert(
    values.every((value) => value !== ''),
    'Visual evidence provenance requires sha, runId and runAttempt.',
  );
  const normalizedSha = values[0].toLowerCase();
  assert(
    COMMIT_SHA_PATTERN.test(normalizedSha),
    'Visual evidence provenance sha must be a 40-character commit SHA.',
  );
  return {
    sha: normalizedSha,
    runId: normalizePositiveInteger(values[1], 'Visual evidence runId'),
    runAttempt: normalizePositiveInteger(
      values[2],
      'Visual evidence runAttempt',
    ),
  };
}

export function readExpectedCoverage(filePath) {
  const evidence = readOptionalJsonEvidence(filePath, 'expected coverage');
  if (evidence.status !== 'present') {
    return { status: evidence.status, scenarios: [] };
  }
  const scenarios = normalizeExpectedScenarios(evidence.value);
  return scenarios === null
    ? { status: 'malformed', scenarios: [] }
    : { status: 'present', scenarios };
}

function scenarioKey(scenario) {
  return [
    scenario.platform,
    scenario.app,
    scenario.device,
    scenario.state,
    scenario.theme ?? '',
    scenario.outcome ?? '',
  ].join('\u0000');
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readProjectEvidenceSummary(artifactDir) {
  return readOptionalJsonEvidence(
    join(artifactDir, 'evidence-summary.json'),
    'evidence summary',
  );
}

function toPositiveInteger(value) {
  const text = String(value ?? '').trim();
  return /^[1-9]\d*$/.test(text) ? Number(text) : null;
}

function validateProjectEvidenceProvenance({
  project,
  evidenceSummary,
  aggregateProvenance,
}) {
  if (aggregateProvenance === null) {
    return {
      status: 'not_checked',
      actual: null,
      reason: null,
    };
  }
  if (evidenceSummary.status === 'absent') {
    return {
      status: 'missing',
      actual: null,
      reason: 'evidence summary is missing',
    };
  }
  if (
    evidenceSummary.status === 'malformed' ||
    !isRecord(evidenceSummary.value)
  ) {
    return {
      status: 'malformed',
      actual: null,
      reason: 'evidence summary is malformed',
    };
  }
  const value = evidenceSummary.value;
  const actual = {
    project: typeof value.project === 'string' ? value.project.trim() : null,
    sha: typeof value.sha === 'string' ? value.sha.trim().toLowerCase() : null,
    runId: toPositiveInteger(value.runId),
    runAttempt: toPositiveInteger(value.runAttempt),
  };
  if (value.schemaVersion !== undefined && value.schemaVersion !== 1) {
    return {
      status: 'mismatched',
      actual,
      reason: 'evidence summary schema version is incompatible',
    };
  }
  if (actual.project !== project) {
    return {
      status: 'mismatched',
      actual,
      reason: 'project identity does not match the evidence summary',
    };
  }
  if (
    actual.sha === null ||
    actual.sha !== aggregateProvenance.sha ||
    actual.runId === null ||
    actual.runId !== aggregateProvenance.runId ||
    actual.runAttempt === null ||
    actual.runAttempt !== aggregateProvenance.runAttempt
  ) {
    return {
      status: 'mismatched',
      actual,
      reason: 'commit SHA, run ID or run attempt does not match this CI run',
    };
  }
  return {
    status: 'present',
    actual,
    reason: null,
  };
}

function aggregatePresentProject({
  project,
  collected,
  resolvedOutput,
  screenshotSources,
  seenScenarios,
  mergedScenarios,
  malformedCoverageProjects,
}) {
  const screenshotFiles = walkRegularFiles(collected.screenshotsDir).filter(
    (file) => {
      if (isNestedScreenshot(file.relPath)) {
        return true;
      }
      return false;
    },
  );
  let ignoredScreenshots = 0;
  const nestedScreenshots = [];
  for (const file of walkRegularFiles(collected.screenshotsDir)) {
    if (
      !isNestedScreenshot(file.relPath) &&
      file.relPath.toLowerCase().endsWith('.png')
    ) {
      ignoredScreenshots += 1;
    }
  }
  let screenshotCount = 0;
  for (const file of screenshotFiles.sort((left, right) =>
    left.relPath.localeCompare(right.relPath),
  )) {
    const existing = screenshotSources.get(file.relPath);
    assert(
      existing === undefined,
      `Duplicate screenshot identifier '${file.relPath}' in projects '${existing}' and '${project}'.`,
    );
    screenshotSources.set(file.relPath, project);
    const target = join(resolvedOutput, ...file.relPath.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file.fullPath, target);
    screenshotCount += 1;
  }
  if (collected.coverage.status === 'malformed') {
    malformedCoverageProjects.push(project);
  }
  let projectScenarios = 0;
  for (const scenario of collected.scenarios) {
    const key = scenarioKey(scenario);
    if (seenScenarios.has(key)) {
      continue;
    }
    seenScenarios.add(key);
    mergedScenarios.push(scenario);
    projectScenarios += 1;
  }
  return {
    screenshotCount,
    ignoredScreenshots,
    projectScenarios,
    coverageStatus: collected.coverage.status,
  };
}

function missingArtifactProjectResult(project, provenance, arrays) {
  arrays.missingProjects.push(project);
  arrays.missingProvenanceProjects.push(project);
  arrays.incompatibleProvenanceProjects.push(project);
  arrays.provenanceMismatches.push({
    project,
    reason: 'artifact is missing',
    expected: provenance,
    actual: null,
  });
  return {
    project,
    artifact: 'missing',
    screenshots: 0,
    expectedScenarios: 0,
    provenanceStatus: 'missing',
    provenance: null,
    provenanceReason: 'artifact is missing',
  };
}

function incompatibleProjectSummary(project, collected, provenance, arrays) {
  const status = collected.projectProvenance.status;
  if (status === 'missing') {
    arrays.missingProvenanceProjects.push(project);
  } else if (status === 'malformed') {
    arrays.malformedProvenanceProjects.push(project);
  } else if (status === 'mismatched') {
    arrays.mismatchedProvenanceProjects.push(project);
  }
  arrays.incompatibleProvenanceProjects.push(project);
  arrays.provenanceMismatches.push({
    project,
    reason: collected.projectProvenance.reason,
    expected: provenance,
    actual: collected.projectProvenance.actual,
  });
  return {
    project,
    artifact: 'present',
    screenshots: 0,
    expectedScenarios: 0,
    expectedCoverageStatus: 'absent',
    provenanceStatus: status,
    provenance: collected.projectProvenance.actual,
    provenanceReason: collected.projectProvenance.reason,
  };
}

function isNestedScreenshot(relPath) {
  if (!relPath.toLowerCase().endsWith('.png')) {
    return false;
  }
  const parts = relPath.split('/');
  return (
    parts.length === 3 &&
    parts.every(
      (part) =>
        part.length > 0 &&
        part !== '.' &&
        part !== '..' &&
        !part.includes('\\'),
    )
  );
}

function resolveProjectArtifactDir(artifactsRoot, project, projectCount) {
  const nested = join(artifactsRoot, `${ARTIFACT_PREFIX}${project}`);
  if (existsSync(nested)) {
    return nested;
  }
  if (projectCount === 1) {
    const directLayoutMarkers = [
      'expected-coverage.json',
      'playwright-results.json',
      'screenshots',
    ];
    if (
      directLayoutMarkers.some((name) => existsSync(join(artifactsRoot, name)))
    ) {
      return artifactsRoot;
    }
  }
  return null;
}

function collectProjectEvidence({ project, artifactDir, aggregateProvenance }) {
  const evidenceSummary = readProjectEvidenceSummary(artifactDir);
  const projectProvenance = validateProjectEvidenceProvenance({
    project,
    evidenceSummary,
    aggregateProvenance,
  });
  if (
    projectProvenance.status !== 'present' &&
    projectProvenance.status !== 'not_checked'
  ) {
    return {
      skip: true,
      screenshotFiles: [],
      coverage: { status: 'absent', scenarios: [] },
      scenarios: [],
      projectProvenance,
    };
  }
  const coverage = readExpectedCoverage(
    join(artifactDir, 'expected-coverage.json'),
  );
  return {
    skip: false,
    screenshotsDir: join(artifactDir, 'screenshots'),
    coverage,
    scenarios: coverage.scenarios,
    projectProvenance,
  };
}

export function stageAggregatedVisualEvidence({
  artifactsRoot,
  projects = [],
  outputDir,
  sha = null,
  runId = null,
  runAttempt = null,
}) {
  assert(
    typeof artifactsRoot === 'string' && artifactsRoot.trim().length > 0,
    'A visual evidence artifacts root is required.',
  );
  assert(
    typeof outputDir === 'string' && outputDir.trim().length > 0,
    'A visual evidence output directory is required.',
  );
  const provenance = normalizeVisualProvenance({ sha, runId, runAttempt });
  const projectList = parseJsonProjectList(projects);
  const resolvedOutput = resolve(outputDir);
  rmSync(resolvedOutput, { recursive: true, force: true });
  mkdirSync(resolvedOutput, { recursive: true });

  const projectSummaries = [];
  const missingProjects = [];
  const malformedCoverageProjects = [];
  const missingProvenanceProjects = [];
  const mismatchedProvenanceProjects = [];
  const malformedProvenanceProjects = [];
  const incompatibleProvenanceProjects = [];
  const provenanceMismatches = [];
  const mergedScenarios = [];
  const seenScenarios = new Set();
  const screenshotSources = new Map();
  const arrays = {
    missingProjects,
    missingProvenanceProjects,
    malformedProvenanceProjects,
    mismatchedProvenanceProjects,
    incompatibleProvenanceProjects,
    provenanceMismatches,
  };
  let screenshotCount = 0;
  let ignoredScreenshots = 0;

  for (const project of projectList) {
    const artifactDir = resolveProjectArtifactDir(
      artifactsRoot,
      project,
      projectList.length,
    );
    if (artifactDir === null) {
      projectSummaries.push(
        missingArtifactProjectResult(project, provenance, arrays),
      );
      continue;
    }
    const collected = collectProjectEvidence({
      project,
      artifactDir,
      aggregateProvenance: provenance,
    });
    if (collected.skip) {
      projectSummaries.push(
        incompatibleProjectSummary(project, collected, provenance, arrays),
      );
      continue;
    }
    const aggregated = aggregatePresentProject({
      project,
      collected,
      resolvedOutput,
      screenshotSources,
      seenScenarios,
      mergedScenarios,
      malformedCoverageProjects,
    });
    screenshotCount += aggregated.screenshotCount;
    ignoredScreenshots += aggregated.ignoredScreenshots;
    projectSummaries.push({
      project,
      artifact: 'present',
      screenshots: aggregated.screenshotCount,
      expectedScenarios: aggregated.projectScenarios,
      expectedCoverageStatus: aggregated.coverageStatus,
      provenanceStatus: collected.projectProvenance.status,
      provenance: collected.projectProvenance.actual,
      provenanceReason: null,
    });
  }

  if (mergedScenarios.length > 0) {
    writeFileSync(
      join(resolvedOutput, 'expected-coverage.json'),
      `${JSON.stringify({ expected: mergedScenarios }, null, 2)}\n`,
    );
  }
  const summary = {
    schemaVersion: 1,
    projects: projectList,
    provenance,
    projectEvidence: projectSummaries,
    screenshotCount,
    ignoredScreenshots,
    expectedScenarioCount: mergedScenarios.length,
    missingProjects,
    malformedCoverageProjects,
    missingProvenanceProjects,
    mismatchedProvenanceProjects,
    malformedProvenanceProjects,
    incompatibleProvenanceProjects,
    provenanceMismatches,
  };
  writeFileSync(
    join(resolvedOutput, 'visual-evidence-summary.json'),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  return summary;
}

function runCli(argv) {
  const [command, ...rest] = argv;
  const options = parseFlags(rest);
  if (command !== 'stage') {
    throw new Error(`Unsupported command: ${String(command)}`);
  }
  const summary = stageAggregatedVisualEvidence({
    artifactsRoot: options.artifactsRoot,
    projects: options.projects ? JSON.parse(options.projects) : [],
    outputDir: options.output,
    sha: options.sha ?? null,
    runId: options.runId ?? null,
    runAttempt: options.runAttempt ?? null,
  });
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

runCliMain(import.meta.url, runCli);
