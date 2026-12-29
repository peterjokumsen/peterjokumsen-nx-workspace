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

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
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

export function stageAggregatedVisualEvidence({
  artifactsRoot,
  projects = [],
  outputDir,
}) {
  assert(
    typeof artifactsRoot === 'string' && artifactsRoot.trim().length > 0,
    'A visual evidence artifacts root is required.',
  );
  assert(
    typeof outputDir === 'string' && outputDir.trim().length > 0,
    'A visual evidence output directory is required.',
  );
  const projectList = parseJsonProjectList(projects);
  const resolvedOutput = resolve(outputDir);
  rmSync(resolvedOutput, { recursive: true, force: true });
  mkdirSync(resolvedOutput, { recursive: true });

  const projectSummaries = [];
  const missingProjects = [];
  const malformedCoverageProjects = [];
  const mergedScenarios = [];
  const seenScenarios = new Set();
  let screenshotCount = 0;
  let ignoredScreenshots = 0;

  for (const project of projectList) {
    const artifactDir = resolveProjectArtifactDir(
      artifactsRoot,
      project,
      projectList.length,
    );
    if (artifactDir === null) {
      missingProjects.push(project);
      projectSummaries.push({
        project,
        artifact: 'missing',
        screenshots: 0,
        expectedScenarios: 0,
      });
      continue;
    }
    const screenshotsDir = join(artifactDir, 'screenshots');
    const screenshotFiles = walkRegularFiles(screenshotsDir).filter((file) => {
      if (isNestedScreenshot(file.relPath)) {
        return true;
      }
      if (file.relPath.toLowerCase().endsWith('.png')) {
        ignoredScreenshots += 1;
      }
      return false;
    });
    for (const file of screenshotFiles) {
      const target = join(resolvedOutput, ...file.relPath.split('/'));
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(file.fullPath, target);
      screenshotCount += 1;
    }

    const coverage = readExpectedCoverage(
      join(artifactDir, 'expected-coverage.json'),
    );
    if (coverage.status === 'malformed') {
      malformedCoverageProjects.push(project);
    }
    let projectScenarios = 0;
    for (const scenario of coverage.scenarios) {
      const key = scenarioKey(scenario);
      if (seenScenarios.has(key)) {
        continue;
      }
      seenScenarios.add(key);
      mergedScenarios.push(scenario);
      projectScenarios += 1;
    }
    projectSummaries.push({
      project,
      artifact: 'present',
      screenshots: screenshotFiles.length,
      expectedScenarios: projectScenarios,
      expectedCoverageStatus: coverage.status,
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
    projectEvidence: projectSummaries,
    screenshotCount,
    ignoredScreenshots,
    expectedScenarioCount: mergedScenarios.length,
    missingProjects,
    malformedCoverageProjects,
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
  });
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

runCliMain(import.meta.url, runCli);
