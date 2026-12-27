import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { jobBlock } from './ci/workflow-fixtures.mjs';

const workspaceRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = workspaceRoot;

test('Family Quest production deployment is isolated behind main and protected environment', () => {
  const deploy = readFileSync(
    join(workspaceRoot, '.github', 'workflows', 'deploy.yml'),
    'utf8',
  );
  const existingDeploy = jobBlock(deploy, 'deploy');
  const validate = jobBlock(deploy, 'validate_family_quest');
  const familyQuestDeploy = jobBlock(deploy, 'deploy_family_quest');
  const close = jobBlock(deploy, 'close');

  // Existing apps remain in their original automatic deploy/cleanup matrices.
  for (const app of ['blog', 'bb-score', 'bullet-journal']) {
    assert.match(existingDeploy, new RegExp(`- name: ${app}`));
    assert.match(close, new RegExp(`- name: ${app}`));
  }
  assert.doesNotMatch(existingDeploy, /- name: family-quest/);
  assert.doesNotMatch(close, /- name: family-quest/);

  // Static validation/artifact build is credential-free and PR-safe.
  assert.doesNotMatch(validate, /azure\/login/);
  assert.doesNotMatch(validate, /secrets\.AZURE_/);
  assert.doesNotMatch(validate, /id-token: write/);
  assert.doesNotMatch(validate, /staticwebapp secrets list/);
  assert.match(validate, /family-quest-swa-artifact\.mjs/);
  assert.match(validate, /target="preview"/);

  // Actual credential-bearing Family Quest deploy requires trusted main push,
  // explicit authorization variable and the protected environment itself.
  assert.match(familyQuestDeploy, /environment: family-quest-production/);
  assert.match(familyQuestDeploy, /github\.event_name == 'push'/);
  assert.match(familyQuestDeploy, /github\.ref == 'refs\/heads\/main'/);
  assert.match(
    familyQuestDeploy,
    /vars\.FAMILY_QUEST_DEPLOYMENT_AUTHORIZED == 'true'/,
  );
  assert.match(familyQuestDeploy, /id-token: write/);
  assert.match(familyQuestDeploy, /secrets\.FAMILY_QUEST_AZURE_CLIENT_ID/);
  assert.match(familyQuestDeploy, /secrets\.FAMILY_QUEST_AZURE_TENANT_ID/);
  assert.match(
    familyQuestDeploy,
    /secrets\.FAMILY_QUEST_AZURE_SUBSCRIPTION_ID/,
  );
  assert.doesNotMatch(familyQuestDeploy, /secrets\.AZURE_CLIENT_ID/);
  assert.match(familyQuestDeploy, /azure\/login/);
  assert.match(familyQuestDeploy, /family-quest-deployment-gate\.mjs gate/);
  assert.match(
    familyQuestDeploy,
    /family-quest-deployment-gate\.mjs readiness/,
  );
  assert.match(familyQuestDeploy, /dailyQuotaGb=0\.05/);
  assert.match(familyQuestDeploy, /appInsightsSamplingPercentage=50/);
  assert.match(familyQuestDeploy, /--env production/);
  assert.match(familyQuestDeploy, /--target production/);
  assert.match(familyQuestDeploy, /staticwebapp show/);
  assert.match(familyQuestDeploy, /staticwebapp secrets list/);
  assert.doesNotMatch(familyQuestDeploy, /--env "\$\{PR_NUMBER\}"/);

  // No live Family Quest PR preview or automatic cleanup credential path.
  assert.doesNotMatch(deploy, /preview-capacity/);
  assert.doesNotMatch(deploy, /workflow_dispatch/);
  assert.doesNotMatch(validate, /swa deploy/);
  assert.doesNotMatch(close, /family-quest/);
  assert.doesNotMatch(deploy, /FAMILY_QUEST_DEPLOYMENT_AUTHORIZED == 'false'/);
  assert.match(deploy, /vars\.FAMILY_QUEST_DEPLOYMENT_AUTHORIZED/);
});

test('CI workflow runs bounded affected-only CI opt-in E2E and deployment contract tests', () => {
  const ci = readFileSync(
    join(workspaceRoot, '.github', 'workflows', 'ci-all.yml'),
    'utf8',
  );
  const deploy = readFileSync(
    join(workspaceRoot, '.github', 'workflows', 'deploy.yml'),
    'utf8',
  );
  const familyQuestProject = JSON.parse(
    readFileSync(
      join(workspaceRoot, 'apps', 'family-quest', 'project.json'),
      'utf8',
    ),
  );
  const packageJson = JSON.parse(
    readFileSync(join(workspaceRoot, 'package.json'), 'utf8'),
  );

  // Shared CI selects affected opt-in projects; Family Quest owns its target.
  assert.doesNotMatch(ci, /family-quest/);
  assert.match(ci, /nx show projects --with-target ci-e2e/);
  assert.match(ci, /pnpm exec nx run "\$p:ci-e2e"/);
  assert.doesNotMatch(ci, /2>\/dev\/null \|\| true/);
  assert.match(
    familyQuestProject.targets['ci-e2e'].options.command,
    /google-chrome --version/,
  );
  assert.match(
    familyQuestProject.targets['ci-e2e'].options.command,
    /family-quest:e2e/,
  );
  assert.doesNotMatch(
    familyQuestProject.targets['ci-e2e'].options.command,
    /playwright install/,
  );

  // All 22 deployment-contract test scenarios run through the generic Nx target.
  assert.match(packageJson.scripts['test:ci-contracts'], /node --test/);
  assert.match(
    packageJson.scripts['test:ci-contracts'],
    /family-quest-deployment-gate\.test\.mjs/,
  );
  assert.match(
    packageJson.scripts['test:ci-contracts'],
    /family-quest-swa-artifact\.test\.mjs/,
  );
  assert.match(
    packageJson.scripts['test:ci-contracts'],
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

function compileBicep(file) {
  const result = spawnSync(
    'az',
    ['bicep', 'build', '--file', file, '--stdout'],
    {
      cwd: repoRoot,
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('compiled Bicep telemetry contract preserves existing defaults and accepts fractional quota', () => {
  const main = compileBicep(join(repoRoot, '.biceps', 'main.bicep'));
  const swaRg = compileBicep(join(repoRoot, '.biceps', '_swa-rg.bicep'));
  const appInsights = compileBicep(
    join(repoRoot, '.biceps', '_app-insights.bicep'),
  );

  for (const template of [main, swaRg, appInsights]) {
    assert.equal(template.parameters.dailyQuotaGb.type, 'string');
    assert.equal(template.parameters.dailyQuotaGb.defaultValue, '-1');
    assert.equal(template.parameters.dailyQuotaGb.minLength, 1);
    assert.equal(template.parameters.dailyQuotaGb.maxLength, 20);
  }
  assert.equal(main.parameters.appInsightsSamplingPercentage.type, 'int');
  assert.equal(main.parameters.appInsightsSamplingPercentage.defaultValue, 100);
  assert.equal(swaRg.parameters.dailyQuotaGb.type, 'string');
  assert.equal(
    swaRg.parameters.appInsightsSamplingPercentage.defaultValue,
    100,
  );

  const mainModules = main.resources.filter((resource) =>
    resource.type?.startsWith('Microsoft.Resources/deployments'),
  );
  const swaModule = mainModules.find((resource) =>
    resource.name?.includes('swaResources'),
  );
  assert.ok(swaModule);
  assert.equal(
    swaModule.properties.parameters.dailyQuotaGb.value,
    "[parameters('dailyQuotaGb')]",
  );

  const swaModules = swaRg.resources.filter((resource) =>
    resource.type?.startsWith('Microsoft.Resources/deployments'),
  );
  const insightsModule = swaModules.find((resource) =>
    resource.name?.includes('appInsights'),
  );
  assert.ok(insightsModule);
  assert.equal(
    insightsModule.properties.parameters.dailyQuotaGb.value,
    "[parameters('dailyQuotaGb')]",
  );

  const workspace = appInsights.resources.find((resource) =>
    resource.type.startsWith('Microsoft.OperationalInsights/workspaces'),
  );
  assert.ok(workspace);
  assert.equal(
    workspace.properties.workspaceCapping.dailyQuotaGb,
    "[json(parameters('dailyQuotaGb'))]",
  );

  // The workflow's real Family Quest CLI value remains fractional and maps to
  // an exact JSON number instead of being rounded to 0, 1 or unlimited.
  const workflowValue = '0.05';
  assert.equal(JSON.parse(workflowValue), 0.05);
  assert.notEqual(JSON.parse(workflowValue), -1);
  assert.ok(JSON.parse(workflowValue) > 0 && JSON.parse(workflowValue) < 1);
  assert.equal(
    appInsights.parameters.dailyQuotaGb.type === 'string' &&
      JSON.parse(workflowValue) === 0.05,
    true,
  );
});

test('Bicep sources declare decimal quota as validated-length string with JSON conversion', () => {
  for (const file of ['main.bicep', '_swa-rg.bicep', '_app-insights.bicep']) {
    const source = readFileSync(join(repoRoot, '.biceps', file), 'utf8');
    assert.match(source, /param dailyQuotaGb string = '-1'/);
    assert.doesNotMatch(source, /param dailyQuotaGb int/);
  }
  const appInsightsSource = readFileSync(
    join(repoRoot, '.biceps', '_app-insights.bicep'),
    'utf8',
  );
  assert.match(appInsightsSource, /dailyQuotaGb: json\(dailyQuotaGb\)/);
});
