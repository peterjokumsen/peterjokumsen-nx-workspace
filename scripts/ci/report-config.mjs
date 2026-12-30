#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { parseJsonProjectList } from './affected-manifest.mjs';
import { parseFlags, runCliMain } from './cli-args.mjs';
import {
  assertSafeRelativePath,
  discoverJestProjects,
} from './coverage-projects.mjs';

export const SONAR_PROJECT_KEY = 'peterjokumsen_peterjokumsen-nx-workspace';
export const VISUAL_ARTIFACT_NAME = 'e2e-visual-evidence';
export const CI_JOB_NAMES = {
  repositoryChecks: 'Repository checks 🔎',
  unitChecks: 'Unit checks & coverage 🧪',
  projectChecks: 'Nx project checks 🧪',
};
const ARTIFACT_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function sanitizeIdentifier(value) {
  let normalized = String(value)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '');
  while (normalized.endsWith('-') || normalized.endsWith('.')) {
    normalized = normalized.slice(0, -1);
  }
  assert(normalized.length > 0, `Unable to derive identifier for "${value}".`);
  return normalized;
}

function uniqueIdentifier(value, used) {
  const base = sanitizeIdentifier(value);
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

export function discoverCoverageEntries(
  workspaceRoot = process.cwd(),
  affectedProjects = [],
) {
  const affected = new Set(parseJsonProjectList(affectedProjects));
  if (affected.size === 0) {
    return [];
  }
  return discoverJestProjects(workspaceRoot)
    .filter((entry) => affected.has(entry.project))
    .map((entry) => ({
      project: entry.project,
      lcovPath: `${entry.projectRoot}/lcov.info`,
    }));
}

function normalizeCoverageEntries(coverageEntries) {
  const seen = new Set();
  const normalized = [];
  for (const entry of coverageEntries) {
    assert(
      entry !== null &&
        typeof entry === 'object' &&
        typeof entry.project === 'string' &&
        entry.project.trim().length > 0,
      'Coverage entries require a project name.',
    );
    assertSafeRelativePath(
      entry.lcovPath,
      `Coverage path for ${entry.project}`,
    );
    if (seen.has(entry.project)) {
      continue;
    }
    seen.add(entry.project);
    normalized.push({
      project: entry.project.trim(),
      lcovPath: entry.lcovPath.trim(),
    });
  }
  return normalized.sort((left, right) =>
    left.project.localeCompare(right.project),
  );
}

export function buildCiReportConfig({
  affectedProjects = [],
  ciE2eProjects = [],
  coverageEntries = [],
  baseSha = null,
  headSha = null,
  sonarEnabled = false,
  sonarJob = 'sonar',
  sonarProjectKey = SONAR_PROJECT_KEY,
} = {}) {
  const affected = parseJsonProjectList(affectedProjects);
  const e2eProjects = parseJsonProjectList(ciE2eProjects);
  const coverage = normalizeCoverageEntries(coverageEntries);

  const artifacts = [];
  const usedIds = new Set();
  if (coverage.length > 0) {
    artifacts.push({ name: 'ci-coverage', path: 'coverage' });
  }

  const tests = [];
  for (const project of e2eProjects) {
    const evidenceArtifact = `e2e-evidence-${project}`;
    assert(
      ARTIFACT_NAME_PATTERN.test(evidenceArtifact),
      `Invalid E2E artifact name for project "${project}".`,
    );
    assertSafeRelativePath(`e2e/${project}`, `E2E path for ${project}`);
    artifacts.push({
      name: evidenceArtifact,
      path: `e2e/${project}`,
    });
    tests.push({
      id: uniqueIdentifier(`${project}-e2e`, usedIds),
      label: `${project} E2E`,
      platform: 'playwright',
      producer: 'e2e_affected',
      job: `E2E affected (${project}) 🎭`,
      adapter: 'playwright-json',
      path: `e2e/${project}/playwright-results.json`,
    });
  }

  const coverageAdapters = coverage.map((entry) => ({
    id: uniqueIdentifier(entry.project, usedIds),
    label: entry.project,
    job: CI_JOB_NAMES.unitChecks,
    adapter: 'lcov',
    path: `coverage/${entry.lcovPath}`,
    source: `ci-coverage/${entry.lcovPath}`,
    reportName: entry.project,
  }));

  const config = {
    schemaVersion: 1,
    gate: {
      job: CI_JOB_NAMES.projectChecks,
      requiredJobs: [
        {
          id: CI_JOB_NAMES.repositoryChecks,
          label: CI_JOB_NAMES.repositoryChecks,
        },
        {
          id: CI_JOB_NAMES.projectChecks,
          label: CI_JOB_NAMES.projectChecks,
        },
      ],
    },
    artifacts,
    tests,
    coverage: coverageAdapters,
    links: [
      {
        label: 'E2E & reporting guide',
        url: 'https://github.com/peterjokumsen/peterjokumsen-nx-workspace/blob/main/docs/ci-e2e-reporting.md',
        kind: 'docs',
      },
    ],
    producer: {
      id: 'nx-workspace-ci',
      label: 'Nx Workspace CI',
    },
    extension: {
      affectedProjects: affected,
      ciE2eProjects: e2eProjects,
      baseSha,
      headSha,
    },
  };

  if (sonarEnabled) {
    assert(
      typeof sonarJob === 'string' && sonarJob.trim().length > 0,
      'Sonar report job name is required when Sonar evidence is enabled.',
    );
    assert(
      typeof sonarProjectKey === 'string' &&
        /^[A-Za-z0-9_.:-]+$/.test(sonarProjectKey.trim()),
      'Sonar report project key is invalid.',
    );
    config.sonar = {
      provider: 'sonarcloud',
      job: sonarJob.trim(),
      projectKey: sonarProjectKey.trim(),
    };
  }

  if (e2eProjects.length > 0) {
    artifacts.push({
      name: VISUAL_ARTIFACT_NAME,
      path: 'visual',
    });
    config.visual = {
      // The required aggregate gate reflects every affected E2E matrix job.
      job: CI_JOB_NAMES.projectChecks,
      artifactName: VISUAL_ARTIFACT_NAME,
      screenshotsPath: 'visual',
      expectedCoveragePath: 'visual/expected-coverage.json',
      workflows: ['ci-all.yml'],
      branch: 'main',
      maxRuns: 30,
    };
  }

  return config;
}

function runCli(argv) {
  const options = parseFlags(argv);
  const affectedProjects = options.affectedProjects
    ? JSON.parse(options.affectedProjects)
    : [];
  const ciE2eProjects = options.ciE2eProjects
    ? JSON.parse(options.ciE2eProjects)
    : [];
  const coverageEntries = options.coverageEntries
    ? JSON.parse(options.coverageEntries)
    : discoverCoverageEntries(
        options.workspaceRoot ?? process.cwd(),
        affectedProjects,
      );

  let sonarEnabled = false;
  if (options.sonarEnabled !== undefined) {
    if (options.sonarEnabled === 'true') {
      sonarEnabled = true;
    } else if (options.sonarEnabled !== 'false') {
      throw new Error('--sonar-enabled must be true or false.');
    }
  }

  const config = buildCiReportConfig({
    affectedProjects,
    ciE2eProjects,
    coverageEntries,
    baseSha: options.baseSha ?? null,
    headSha: options.headSha ?? null,
    sonarEnabled,
    sonarJob: options.sonarJob ?? 'sonar',
  });

  if (options.output) {
    writeFileSync(options.output, `${JSON.stringify(config, null, 2)}\n`);
  }
  process.stdout.write(`${JSON.stringify(config)}\n`);
}

runCliMain(import.meta.url, runCli);
