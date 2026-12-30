import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { discoverJestProjects } from '../ci/coverage-projects.mjs';
import { SONAR_PROJECT_KEY } from '../ci/report-config.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const properties = parseProperties(
  readFileSync(join(workspaceRoot, 'sonar-project.properties'), 'utf8'),
);
const config = JSON.parse(
  readFileSync(join(workspaceRoot, 'config/sonar-scanner.json'), 'utf8'),
);
const localConfig = JSON.parse(
  readFileSync(join(workspaceRoot, 'sonar-local.json'), 'utf8'),
);
const packageJson = JSON.parse(
  readFileSync(join(workspaceRoot, 'package.json'), 'utf8'),
);

function parseProperties(content) {
  const entries = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) {
      continue;
    }
    const separator = line.indexOf('=');
    assert.notEqual(separator, -1, `Invalid properties line: ${line}`);
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    assert.equal(Object.hasOwn(entries, key), false, `Duplicate key: ${key}`);
    entries[key] = value;
  }
  return entries;
}

test('canonical Sonar properties match the workspace project and merged coverage report', () => {
  assert.equal(properties['sonar.projectKey'], SONAR_PROJECT_KEY);
  assert.equal(properties['sonar.organization'], 'peterjokumsen');
  assert.equal(properties['sonar.host.url'], 'https://sonarcloud.io');
  assert.equal(properties['sonar.sourceEncoding'], 'UTF-8');
  assert.equal(properties['sonar.sources'], '.');
  assert.equal(
    properties['sonar.javascript.lcov.reportPaths'],
    localConfig.coverage.commands[0].reports[0].path,
  );
  assert.equal(
    localConfig.coverage.commands[0].reports[0].path,
    'coverage/sonar/lcov.info',
  );
  assert.match(properties['sonar.exclusions'], /node_modules/);
  assert.match(properties['sonar.exclusions'], /dist/);
  assert.match(properties['sonar.exclusions'], /coverage/);
  assert.match(properties['sonar.exclusions'], /pnpm-lock\.yaml/);
  assert.match(properties['sonar.test.inclusions'], /\*\*\/\*\.spec\.ts/);
  assert.match(properties['sonar.test.inclusions'], /\*\*\/\*\.test\.mjs/);
});

test('pinned scanner configuration matches the verified reference toolchain', () => {
  assert.equal(config.schemaVersion, 1);
  assert.equal(config.scanner.version, '8.5.0.16571');
  assert.equal(config.scanner.actionVersion, 'v9.0.0');
  assert.equal(
    config.scanner.action,
    'SonarSource/sonarqube-scan-action@df8fcbf68e4d0aa897a60b23717c13dec6bfe079',
  );
  assert.equal(
    config.scanner.binariesUrl,
    'https://binaries.sonarsource.com/Distribution/sonar-scanner-cli',
  );
  assert.deepEqual(Object.keys(config.scanner.sha256).sort(), [
    'linux-aarch64',
    'linux-x64',
    'macosx-aarch64',
    'macosx-x64',
    'windows-x64',
  ]);
  for (const digest of Object.values(config.scanner.sha256)) {
    assert.match(digest, /^[a-f0-9]{64}$/);
  }
  assert.deepEqual(Object.keys(config).sort(), ['scanner', 'schemaVersion']);
  assert.equal(localConfig.schemaVersion, 1);
  assert.equal(localConfig.hostUrl, 'https://sonarcloud.io');
  assert.equal(localConfig.coverage.commands.length, 1);
  assert.equal(localConfig.coverage.commands[0].id, 'jest-lcov');
  assert.deepEqual(localConfig.coverage.commands[0].argv, [
    'node',
    'scripts/sonar/prepare-coverage.mjs',
  ]);
  assert.equal(localConfig.coverage.commands[0].workingDirectory, '.');
  assert.deepEqual(localConfig.coverage.commands[0].reports, [
    {
      path: 'coverage/sonar/lcov.info',
      format: 'lcov',
      language: 'javascript',
    },
  ]);
  assert.ok(
    existsSync(join(workspaceRoot, localConfig.coverage.commands[0].argv[1])),
  );
  assert.equal(localConfig.local.targetNamespacePrefix, 'local-');
  assert.equal(
    localConfig.local.defaultResultPath,
    'dist/sonar-local/result.json',
  );
  assert.equal(localConfig.local.toolCacheDir, '.cache/sonar-scanner');
  assert.match(packageJson.scripts['sonar:coverage'], /prepare-coverage\.mjs/);
});

test('discovers every Jest project including shared libraries and Family Quest libs', () => {
  const projects = discoverJestProjects(workspaceRoot);
  const names = projects.map((project) => project.project);
  assert.equal(names.includes('ci-contracts'), false);
  assert.equal(names.length, 17);
  for (const expected of [
    'bb-score',
    'blog',
    'bullet-journal',
    'family-quest',
    'family-quest-api',
    'family-quest-data-access',
    'family-quest-domain',
    'family-quest-feature-quests',
    'family-quest-feature-shell',
    'family-quest-local-dev',
    'family-quest-sheets',
    'md-parser',
    'md-renderer',
    'ng-services',
    'ts-md-models',
    'ts-utils',
    'ui-elements',
  ]) {
    assert.ok(names.includes(expected), `Missing Jest project ${expected}`);
  }
  for (const project of projects) {
    assert.equal(project.lcovPath, `coverage/${project.projectRoot}/lcov.info`);
    assert.ok(
      existsSync(join(workspaceRoot, project.projectRoot, 'jest.config.ts')),
    );
  }
});
