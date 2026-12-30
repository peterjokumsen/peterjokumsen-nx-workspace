import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const read = (relative) => readFileSync(join(workspaceRoot, relative), 'utf8');

test('agent guidance discovers pinned local preflight and preserves authoritative checks', () => {
  const agents = read('AGENTS.md');
  const implement = read('.agents/workflows/implement.md');
  const playbooks = read('docs/AGENT_PLAYBOOKS.md');
  const migration = read('docs/sonar-migration.md');
  const sonarLocal = read('docs/sonar-local.md');
  const reporting = read('docs/ci-e2e-reporting.md');

  for (const text of [agents, implement]) {
    assert.match(text, /pnpm sonar:local/);
    assert.match(text, /pnpm sonar:local:install/);
    assert.match(text, /advisory/i);
    assert.match(text, /explicit .*authorization|authorized/i);
    assert.match(text, /exact-head/);
    assert.match(text, /blocked/i);
    assert.match(text, /Connected Mode/);
  }
  for (const text of [agents, sonarLocal, migration]) {
    assert.match(text, /v0\.7\.0/);
  }
  assert.match(agents, /SONAR_CI_ENABLED/);
  assert.match(agents, /SONAR_REPORT_ENABLED/);
  assert.match(agents, /docs\/sonar-migration\.md/);
  assert.match(agents, /docs\/sonar-local\.md/);
  assert.match(playbooks, /pnpm sonar:local/);
  assert.match(playbooks, /sonar:local:install/);
  assert.match(migration, /not activated/i);
  assert.match(migration, /Rollback procedure/);
  assert.match(migration, /exact-head/i);
  assert.match(migration, /Connected Mode/);
  assert.match(sonarLocal, /pnpm sonar:local/);
  assert.match(sonarLocal, /Connected Mode/);
  assert.match(sonarLocal, /not-evaluated/);
  assert.match(
    sonarLocal,
    /6eb3077a184098e0c6155ca8b6e12188e979164142269e1774a08dfa373d5294/,
  );
  assert.match(reporting, /v0\.4\.1/);
  assert.match(reporting, /actual[\s\S]*sonar[\s\S]*job/i);
  assert.doesNotMatch(reporting, /v0\.6\.0/);
  assert.doesNotMatch(migration, /v0\.6\.0/);
});

test('report config opt-in only attributes actual successful scanner evidence', () => {
  const workflow = read('.github/workflows/ci-all.yml');
  const start = workflow.indexOf('  publish_report_config:\n');
  assert.notEqual(start, -1);
  const publish = workflow.slice(start);
  assert.match(publish, /needs: \[prepare_affected, test_and_lint, sonar\]/);
  assert.match(
    publish,
    /SONAR_REPORT_ENABLED: \$\{\{ vars\.SONAR_REPORT_ENABLED \|\| 'false' \}\}/,
  );
  assert.match(
    publish,
    /SONAR_CI_ENABLED: \$\{\{ vars\.SONAR_CI_ENABLED \|\| 'false' \}\}/,
  );
  assert.match(publish, /SONAR_JOB_RESULT: \$\{\{ needs\.sonar\.result \}\}/);
  assert.match(
    publish,
    /\[ "\$SONAR_REPORT_ENABLED" = "true" \] && \[ "\$SONAR_CI_ENABLED" = "true" \] && \[ "\$SONAR_JOB_RESULT" = "success" \]/,
  );
  assert.match(publish, /--sonar-enabled "\$sonar_enabled"/);
  assert.doesNotMatch(publish, /secrets\.SONAR_TOKEN/);
});

test('sonar package entry points stay wired to the pinned shared CLI and coverage', () => {
  const packageJson = JSON.parse(read('package.json'));
  assert.equal(
    packageJson.scripts['sonar:local'],
    'node scripts/sonar/local.mjs',
  );
  assert.equal(
    packageJson.scripts['sonar:local:install'],
    'node scripts/sonar/install-local.mjs',
  );
  assert.equal(
    packageJson.scripts['sonar:coverage'],
    'node scripts/sonar/prepare-coverage.mjs',
  );
  assert.match(
    packageJson.scripts['test:ci-contracts'],
    /scripts\/sonar\/\*\.test\.mjs/,
  );
  const reportConfig = read('scripts/ci/report-config.mjs');
  assert.match(reportConfig, /provider: 'sonarcloud'/);
  assert.doesNotMatch(reportConfig, /secrets\./);
  const localWrapper = read('scripts/sonar/local.mjs');
  assert.doesNotMatch(localWrapper, /fetch\(/);
  assert.doesNotMatch(localWrapper, /sonarcloud\.io\/api/);
});
