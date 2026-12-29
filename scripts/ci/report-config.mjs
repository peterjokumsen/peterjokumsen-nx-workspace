#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { parseJsonProjectList } from './affected-manifest.mjs';
import { parseFlags, runCliMain } from './cli-args.mjs';

export const SONAR_PROJECT_KEY = 'peterjokumsen_peterjokumsen-nx-workspace';

export function buildCiReportConfig({
  affectedProjects = [],
  ciE2eProjects = [],
  coverageEntries = [],
  baseSha = null,
  headSha = null,
} = {}) {
  const affected = parseJsonProjectList(affectedProjects);
  const e2eProjects = parseJsonProjectList(ciE2eProjects);

  const artifacts = [{ name: 'ci-coverage', path: 'coverage' }];
  const tests = [];

  for (const project of e2eProjects) {
    artifacts.push({
      name: `e2e-evidence-${project}`,
      path: `e2e/${project}`,
    });
    tests.push({
      id: `${project}-e2e`,
      label: `${project} E2E`,
      platform: 'playwright',
      producer: 'e2e_affected',
      job: `E2E affected (${project}) 🎭`,
      adapter: 'playwright-json',
      path: `e2e/${project}/playwright-results.json`,
    });
  }

  const coverage = coverageEntries.map((entry) => ({
    id: entry.project,
    label: entry.project,
    job: 'Unit checks & coverage 🧪',
    adapter: 'lcov',
    path: `coverage/${entry.lcovPath}`,
    source: `coverage/${entry.lcovPath}`,
    reportName: entry.project,
  }));

  const config = {
    schemaVersion: 1,
    gate: {
      job: 'Nx project checks 🧪',
      requiredJobs: [
        { id: 'lint', label: 'Repository checks 🔎' },
        { id: 'test_and_lint', label: 'Nx project checks 🧪' },
      ],
    },
    artifacts,
    tests,
    coverage,
    sonar: {
      provider: 'sonarcloud',
      job: 'SonarCloud Code Analysis',
      projectKey: SONAR_PROJECT_KEY,
    },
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
    const primaryVisualProject = e2eProjects[0];
    config.visual = {
      job: `E2E affected (${primaryVisualProject}) 🎭`,
      artifactName: `e2e-evidence-${primaryVisualProject}`,
      screenshotsPath: `e2e/${primaryVisualProject}/screenshots`,
      expectedCoveragePath: `e2e/${primaryVisualProject}/expected-coverage.json`,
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
    : [];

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
