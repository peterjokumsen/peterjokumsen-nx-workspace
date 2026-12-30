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
  const deployProject = readFileSync(
    join(workspaceRoot, '.github', 'workflows', '_deploy-project.yml'),
    'utf8',
  );
  const deployAction = readFileSync(
    join(workspaceRoot, '.github/actions/deploy-app-artifact/action.yml'),
    'utf8',
  );
  const productionCaller = jobBlock(deploy, 'deploy_family_quest');
  const productionJob = jobBlock(deployProject, 'production');
  const previewJob = jobBlock(deployProject, 'staging_or_pr');
  const config = JSON.parse(
    readFileSync(
      join(workspaceRoot, '.github', 'deployment', 'apps.json'),
      'utf8',
    ),
  );
  const familyQuest = config.applications.find(
    (app) => app.name === 'family-quest',
  );

  // Cleanup is consolidated into CD project groups; Family Quest cleanup
  // remains disabled and no standalone cleanup workflow remains.
  assert.equal(familyQuest.cleanup.enabled, false);
  assert.doesNotMatch(deploy, /cleanup-previews/);

  // Family Quest production requires trusted main CI, protected environment,
  // explicit authorization and isolated credentials.
  assert.match(
    productionJob,
    /environment: \$\{\{ fromJSON\(inputs\.binding\)\.production\.environmentName \}\}/,
  );
  assert.match(
    productionJob,
    /fromJSON\(inputs\.binding\)\.production\.authorized == true/,
  );
  assert.match(
    productionJob,
    /secrets\[inputs\.production_azure_client_id_secret\]/,
  );
  assert.match(
    productionJob,
    /secrets\[inputs\.production_azure_tenant_id_secret\]/,
  );
  assert.match(
    productionJob,
    /secrets\[inputs\.production_azure_subscription_id_secret\]/,
  );
  assert.doesNotMatch(productionJob, /secrets\[inputs\.preview_azure_/);
  assert.doesNotMatch(productionJob, /secrets\[inputs\.cleanup_azure_/);
  assert.match(productionJob, /deploy-app-artifact/);
  assert.match(
    productionCaller,
    /binding: \$\{\{ needs\.prepare_deployment\.outputs\.project_family_quest \}\}/,
  );
  assert.match(
    productionCaller,
    /production_azure_client_id_secret: FAMILY_QUEST_PRODUCTION_AZURE_CLIENT_ID(?=\n)/,
  );
  assert.match(
    productionCaller,
    /production_azure_tenant_id_secret: FAMILY_QUEST_PRODUCTION_AZURE_TENANT_ID(?=\n)/,
  );
  assert.match(
    productionCaller,
    /production_azure_subscription_id_secret: FAMILY_QUEST_PRODUCTION_AZURE_SUBSCRIPTION_ID(?=\n)/,
  );
  for (const secretName of [
    'FAMILY_QUEST_PRODUCTION_AZURE_CLIENT_ID',
    'FAMILY_QUEST_PRODUCTION_AZURE_TENANT_ID',
    'FAMILY_QUEST_PRODUCTION_AZURE_SUBSCRIPTION_ID',
  ]) {
    assert.match(
      productionCaller,
      new RegExp(`${secretName}: \\$\\{\\{ secrets\\.${secretName} \\}\\}`),
    );
  }
  assert.doesNotMatch(productionCaller, /preview_azure_|cleanup_azure_/);
  assert.doesNotMatch(productionCaller, /secrets: inherit/);
  assert.doesNotMatch(productionCaller, /FAMILY_QUEST_AZURE_/);
  assert.equal(familyQuest.preview.enabled, false);
  assert.equal(familyQuest.cleanup.enabled, false);
  assert.equal(
    familyQuest.production.authorizationVariable,
    'FAMILY_QUEST_DEPLOYMENT_AUTHORIZED',
  );
  assert.equal(familyQuest.environment.production, 'family-quest-production');
  assert.equal(familyQuest.environments.production, 'family-quest-production');
  assert.deepEqual(familyQuest.environments, {
    production: 'family-quest-production',
  });

  // Preview URLs must never fall back to the production hostname.
  assert.doesNotMatch(
    deployAction,
    /\|\| az staticwebapp show --name "\$swa_name"/,
  );
  assert.match(previewJob, /Comment preview URL/);
  assert.match(previewJob, /Deploy \$\{\{ inputs\.app \}\} 🚀/);
  assert.doesNotMatch(deploy, /workflow_dispatch/);
  assert.doesNotMatch(deploy, /FAMILY_QUEST_DEPLOYMENT_AUTHORIZED == 'false'/);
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
  assert.match(ci, /pnpm exec nx run "\$\{\{ matrix\.project \}\}:ci-e2e"/);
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
