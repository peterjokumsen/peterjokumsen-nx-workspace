import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const workspaceRoot = fileURLToPath(new URL('..', import.meta.url));

test('deployment workflow integrates Family Quest only behind fail-closed gates', () => {
  const deploy = readFileSync(
    join(workspaceRoot, '.github', 'workflows', 'deploy.yml'),
    'utf8',
  );
  const familyQuestMatrixRows = deploy.match(/- name: family-quest/g) ?? [];

  assert.ok(
    familyQuestMatrixRows.length >= 2,
    'family-quest must be present in deploy and cleanup matrices',
  );
  assert.match(deploy, /FAMILY_QUEST_DEPLOYMENT_AUTHORIZED/);
  assert.match(deploy, /environment: family-quest-production/);
  assert.match(deploy, /authorize_family_quest:/);
  assert.match(deploy, /needs: authorize_family_quest/);
  assert.match(deploy, /scripts\/family-quest-deployment-gate\.mjs/);
  assert.match(deploy, /scripts\/family-quest-swa-artifact\.mjs/);
  assert.match(deploy, /cleanup-gate/);
  assert.match(deploy, /preview-capacity/);
  assert.match(deploy, /steps\.deployment_ready\.outputs\.ready == 'Yes'/);
  assert.match(deploy, /az staticwebapp environment list/);
  assert.match(deploy, /dailyQuotaGb=/);
  assert.match(deploy, /appInsightsSamplingPercentage=/);
});

test('CI workflow runs bounded affected-only Family Quest E2E and deploy script tests', () => {
  const ci = readFileSync(
    join(workspaceRoot, '.github', 'workflows', 'ci-all.yml'),
    'utf8',
  );
  const deploy = readFileSync(
    join(workspaceRoot, '.github', 'workflows', 'deploy.yml'),
    'utf8',
  );
  const packageJson = JSON.parse(
    readFileSync(join(workspaceRoot, 'package.json'), 'utf8'),
  );

  assert.match(ci, /name: 'Test & lint 🧪'/);
  assert.match(ci, /name: 'Lint 🔎'/);
  assert.match(ci, /family-quest:e2e/);
  assert.doesNotMatch(ci, /family-quest:e2e-ci/);
  assert.match(ci, /family-quest-affected|family_quest_affected/);
  assert.match(ci, /google-chrome --version/);
  assert.doesNotMatch(ci, /playwright install/);
  assert.match(ci, /test:family-quest-deploy/);
  assert.match(packageJson.scripts['test:family-quest-deploy'], /node --test/);
  assert.match(
    packageJson.scripts['test:family-quest-deploy'],
    /family-quest-deployment-gate\.test\.mjs/,
  );
  assert.match(
    packageJson.scripts['test:family-quest-deploy'],
    /family-quest-swa-artifact\.test\.mjs/,
  );
  assert.match(
    packageJson.scripts['test:family-quest-deploy'],
    /family-quest-workflow\.test\.mjs/,
  );
  assert.doesNotMatch(deploy, /workflow_dispatch/);
});

test('Family Quest static web app config pins node:22 API runtime and SPA fallback', () => {
  const config = JSON.parse(
    readFileSync(
      join(
        workspaceRoot,
        'apps',
        'family-quest',
        'public',
        'staticwebapp.config.json',
      ),
      'utf8',
    ),
  );
  assert.deepEqual(config, {
    navigationFallback: {
      rewrite: '/index.html',
      exclude: ['/api/*'],
    },
    platform: {
      apiRuntime: 'node:22',
    },
  });
});

test('Bicep telemetry guardrails default to existing behavior', () => {
  const appInsights = readFileSync(
    join(workspaceRoot, '.biceps', '_app-insights.bicep'),
    'utf8',
  );
  const swaRg = readFileSync(
    join(workspaceRoot, '.biceps', '_swa-rg.bicep'),
    'utf8',
  );
  const main = readFileSync(
    join(workspaceRoot, '.biceps', 'main.bicep'),
    'utf8',
  );

  assert.match(appInsights, /param dailyQuotaGb int = -1/);
  assert.match(appInsights, /param samplingPercentage int = 100/);
  assert.match(swaRg, /param dailyQuotaGb int = -1/);
  assert.match(swaRg, /param appInsightsSamplingPercentage int = 100/);
  assert.match(main, /param dailyQuotaGb int = -1/);
  assert.match(main, /param appInsightsSamplingPercentage int = 100/);
});
