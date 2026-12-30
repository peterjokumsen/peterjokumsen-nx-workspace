import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CI_JOB_NAMES,
  SONAR_PROJECT_KEY,
  VISUAL_ARTIFACT_NAME,
  buildCiReportConfig,
  discoverCoverageEntries,
} from './report-config.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const ciWorkflow = readFileSync(
  join(workspaceRoot, '.github/workflows/ci-all.yml'),
  'utf8',
);

test('builds data-driven report config for multiple affected and opt-in E2E projects', () => {
  const config = buildCiReportConfig({
    affectedProjects: ['family-quest', 'synthetic-demo'],
    ciE2eProjects: ['family-quest', 'synthetic-demo'],
    coverageEntries: [
      { project: 'family-quest', lcovPath: 'apps/family-quest/lcov.info' },
      { project: 'synthetic-demo', lcovPath: 'apps/synthetic-demo/lcov.info' },
    ],
    baseSha: 'a'.repeat(40),
    headSha: 'b'.repeat(40),
  });

  assert.equal(config.schemaVersion, 1);
  assert.equal(config.gate.job, CI_JOB_NAMES.projectChecks);
  assert.deepEqual(config.gate.requiredJobs, [
    {
      id: CI_JOB_NAMES.repositoryChecks,
      label: CI_JOB_NAMES.repositoryChecks,
    },
    { id: CI_JOB_NAMES.projectChecks, label: CI_JOB_NAMES.projectChecks },
  ]);
  for (const jobName of [
    CI_JOB_NAMES.repositoryChecks,
    CI_JOB_NAMES.projectChecks,
  ]) {
    assert.match(ciWorkflow, new RegExp(`name: '${jobName}'`));
  }
  assert.equal(SONAR_PROJECT_KEY, 'peterjokumsen_peterjokumsen-nx-workspace');
  assert.deepEqual(
    config.tests.map((item) => item.id),
    ['family-quest-e2e', 'synthetic-demo-e2e'],
  );
  assert.deepEqual(config.artifacts, [
    { name: 'ci-coverage', path: 'coverage' },
    { name: 'e2e-evidence-family-quest', path: 'e2e/family-quest' },
    { name: 'e2e-evidence-synthetic-demo', path: 'e2e/synthetic-demo' },
    { name: VISUAL_ARTIFACT_NAME, path: 'visual' },
  ]);
  assert.equal(config.coverage.length, 2);
  assert.match(config.coverage[0].id, /^[a-z0-9][a-z0-9._-]*$/);
  assert.equal(config.coverage[0].path, 'coverage/apps/family-quest/lcov.info');
  assert.equal(config.coverage[0].job, CI_JOB_NAMES.unitChecks);
  assert.equal(config.visual?.artifactName, VISUAL_ARTIFACT_NAME);
  assert.equal(config.visual?.screenshotsPath, 'visual');
  assert.equal(
    config.visual?.expectedCoveragePath,
    'visual/expected-coverage.json',
  );
  assert.equal(config.visual?.job, CI_JOB_NAMES.projectChecks);
  assert.deepEqual(config.visual?.workflows, ['ci-all.yml']);
  assert.equal(config.visual?.branch, 'main');
  assert.equal(config.visual?.maxRuns, 30);
  assert.equal(config.sonar, undefined);
  assert.deepEqual(config.extension.affectedProjects, [
    'family-quest',
    'synthetic-demo',
  ]);
});

test('builds valid report config when zero projects are affected', () => {
  const config = buildCiReportConfig({
    affectedProjects: [],
    ciE2eProjects: [],
  });

  assert.equal(config.schemaVersion, 1);
  assert.deepEqual(config.artifacts, []);
  assert.deepEqual(config.tests, []);
  assert.deepEqual(config.coverage, []);
  assert.equal(config.visual, undefined);
  assert.equal(config.gate.job, CI_JOB_NAMES.projectChecks);
  assert.deepEqual(config.extension.affectedProjects, []);
});

test('omits visual configuration when no affected project opts in to E2E', () => {
  const config = buildCiReportConfig({
    affectedProjects: ['blog'],
    ciE2eProjects: [],
    coverageEntries: [{ project: 'blog', lcovPath: 'apps/blog/lcov.info' }],
  });

  assert.equal(config.visual, undefined);
  assert.deepEqual(
    config.artifacts.map((artifact) => artifact.name),
    ['ci-coverage'],
  );
});

test('discovers LCOV coverage entries from affected Jest projects generically', () => {
  const entries = discoverCoverageEntries(workspaceRoot, [
    'family-quest',
    'family-quest-feature-shell',
    'ci-contracts',
  ]);
  assert.deepEqual(entries, [
    {
      project: 'family-quest',
      lcovPath: 'apps/family-quest/lcov.info',
    },
    {
      project: 'family-quest-feature-shell',
      lcovPath: 'ng-libs/family-quest/feature-shell/lcov.info',
    },
  ]);
  assert.deepEqual(discoverCoverageEntries(workspaceRoot, []), []);
});

test('omits Sonar evidence by default and emits compatible opt-in config only when enabled', () => {
  const base = {
    affectedProjects: ['blog'],
    coverageEntries: [{ project: 'blog', lcovPath: 'apps/blog/lcov.info' }],
  };
  assert.equal(buildCiReportConfig(base).sonar, undefined);

  const enabled = buildCiReportConfig({ ...base, sonarEnabled: true });
  assert.deepEqual(enabled.sonar, {
    provider: 'sonarcloud',
    job: 'sonar',
    projectKey: SONAR_PROJECT_KEY,
  });
  assert.deepEqual(Object.keys(enabled.sonar).sort(), [
    'job',
    'projectKey',
    'provider',
  ]);
  assert.match(enabled.sonar.projectKey, /^[A-Za-z0-9_.:-]+$/);

  assert.throws(
    () => buildCiReportConfig({ ...base, sonarEnabled: true, sonarJob: ' ' }),
    /Sonar report job name is required/,
  );
  assert.throws(
    () =>
      buildCiReportConfig({
        ...base,
        sonarEnabled: true,
        sonarProjectKey: 'bad key',
      }),
    /Sonar report project key is invalid/,
  );
});

test('rejects unsafe coverage paths and invalid artifact names', () => {
  assert.throws(() =>
    buildCiReportConfig({
      affectedProjects: ['family-quest'],
      coverageEntries: [
        { project: 'family-quest', lcovPath: '../escape/lcov.info' },
      ],
    }),
  );
  assert.throws(() =>
    buildCiReportConfig({
      affectedProjects: ['@scope/app'],
      ciE2eProjects: ['@scope/app'],
    }),
  );
});
