import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCiReportConfig, SONAR_PROJECT_KEY } from './report-config.mjs';

test('builds data-driven report config for multiple affected and opt-in E2E projects', () => {
  const config = buildCiReportConfig({
    affectedProjects: ['family-quest', 'synthetic-demo'],
    ciE2eProjects: ['family-quest', 'synthetic-demo'],
    coverageEntries: [
      { project: 'family-quest', lcovPath: 'apps/family-quest/lcov.info' },
    ],
    baseSha: 'a'.repeat(40),
    headSha: 'b'.repeat(40),
  });

  assert.equal(config.schemaVersion, 1);
  assert.equal(config.gate.job, 'Nx project checks 🧪');
  assert.equal(config.sonar.projectKey, SONAR_PROJECT_KEY);
  assert.deepEqual(
    config.tests.map((item) => item.id),
    ['family-quest-e2e', 'synthetic-demo-e2e'],
  );
  assert.equal(config.coverage.length, 1);
  assert.equal(config.visual?.artifactName, 'e2e-evidence-family-quest');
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
  assert.deepEqual(config.tests, []);
  assert.deepEqual(config.coverage, []);
  assert.equal(config.visual, undefined);
  assert.deepEqual(config.extension.affectedProjects, []);
});
