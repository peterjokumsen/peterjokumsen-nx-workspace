#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { parseJsonProjectList } from './affected-manifest.mjs';
import { parseFlags, runCliMain } from './cli-args.mjs';

export const SONAR_PROJECT_KEY = 'peterjokumsen_peterjokumsen-nx-workspace';
export const VISUAL_ARTIFACT_NAME = 'e2e-visual-evidence';
export const CI_JOB_NAMES = {
  repositoryChecks: 'Repository checks 🔎',
  unitChecks: 'Unit checks & coverage 🧪',
  projectChecks: 'Nx project checks 🧪',
};

const SKIPPED_DIRECTORIES = new Set([
  '.angular',
  '.git',
  '.nx',
  'coverage',
  'dist',
  'node_modules',
  'report',
]);
const JEST_CONFIG_FILES = [
  'jest.config.cjs',
  'jest.config.js',
  'jest.config.mjs',
  'jest.config.ts',
];
const ARTIFACT_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function assertSafeRelativePath(value, label) {
  assert(
    typeof value === 'string' &&
      value.length > 0 &&
      !value.includes('\\') &&
      !value.includes(':') &&
      !value.startsWith('/') &&
      !value.split('/').includes('..') &&
      !value.split('/').includes(''),
    `${label} must be a safe relative path.`,
  );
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

function hasJestConfig(projectDir) {
  return JEST_CONFIG_FILES.some((name) => existsSync(join(projectDir, name)));
}

function walkProjectConfigs(workspaceRoot, onProjectConfig) {
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) {
          continue;
        }
        visit(join(directory, entry.name));
        continue;
      }
      if (entry.isFile() && entry.name === 'project.json') {
        onProjectConfig(directory, join(directory, entry.name));
      }
    }
  };
  visit(workspaceRoot);
}

export function discoverCoverageEntries(
  workspaceRoot = process.cwd(),
  affectedProjects = [],
) {
  const affected = new Set(parseJsonProjectList(affectedProjects));
  if (affected.size === 0) {
    return [];
  }
  const entries = [];
  walkProjectConfigs(workspaceRoot, (projectDir, projectFile) => {
    let configuration;
    try {
      configuration = JSON.parse(readFileSync(projectFile, 'utf8'));
    } catch {
      throw new Error(`Invalid Nx project configuration: ${projectFile}`);
    }
    const name =
      typeof configuration?.name === 'string' &&
      configuration.name.trim().length > 0
        ? configuration.name.trim()
        : basename(projectDir);
    if (!affected.has(name) || !hasJestConfig(projectDir)) {
      return;
    }
    const relativeRoot = relative(workspaceRoot, projectDir)
      .split(sep)
      .join('/');
    assertSafeRelativePath(relativeRoot, `Coverage root for ${name}`);
    entries.push({ project: name, lcovPath: `${relativeRoot}/lcov.info` });
  });
  return entries
    .filter(
      (entry, index) =>
        entries.findIndex(
          (candidate) => candidate.project === entry.project,
        ) === index,
    )
    .sort((left, right) => left.project.localeCompare(right.project));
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
      scope: 'affected',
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

  const config = buildCiReportConfig({
    affectedProjects,
    ciE2eProjects,
    coverageEntries,
    baseSha: options.baseSha ?? null,
    headSha: options.headSha ?? null,
  });

  if (options.output) {
    writeFileSync(options.output, `${JSON.stringify(config, null, 2)}\n`);
  }
  process.stdout.write(`${JSON.stringify(config)}\n`);
}

runCliMain(import.meta.url, runCli);
