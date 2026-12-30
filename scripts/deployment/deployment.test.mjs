import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCiManifest } from '../ci/affected-manifest.mjs';
import { packageApplicationArtifact } from './artifact.mjs';
import { buildPreviewCleanupPlan, evaluateCleanupPlan } from './cleanup.mjs';
import {
  buildBicepParameters,
  createArtifactBuildPlan,
  createCleanupIntents,
  createDeploymentIntents,
  getApplication,
  getBuildConfiguration,
  getSwaResource,
  loadDeploymentConfig,
} from './config.mjs';
import { checkUrlReadiness } from './readiness.mjs';
import { runWithRetries } from './retry.mjs';
import { baseSha, headSha, prManifest } from './test-fixtures.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const config = loadDeploymentConfig(workspaceRoot);

function pushManifest(overrides = {}) {
  return createCiManifest({
    runId: 1234,
    runAttempt: 1,
    event: 'push',
    sha: headSha,
    baseSha,
    headSha,
    ref: 'refs/heads/main',
    branch: 'main',
    affectedProjects: ['blog', 'family-quest', 'ts-utils'],
    deployableProjects: ['blog', 'family-quest'],
    infrastructureChanged: false,
    ...overrides,
  });
}

test('deployment registry validates all registered applications and build configurations', () => {
  assert.equal(config.schemaVersion, 1);
  assert.deepEqual(
    config.applications.map((app) => app.name),
    ['blog', 'bb-score', 'bullet-journal', 'family-quest'],
  );
  assert.equal(
    getBuildConfiguration(getApplication(config, 'blog'), 'pull_request'),
    'staging',
  );
  assert.equal(
    getBuildConfiguration(getApplication(config, 'bb-score'), 'pull_request'),
    'production',
  );
  assert.equal(
    getBuildConfiguration(getApplication(config, 'family-quest'), 'push'),
    'production',
  );
  assert.deepEqual(getSwaResource(getApplication(config, 'blog')), {
    swaName: 'blog-static-web-app',
    resourceGroup: 'blog-swa-rg',
  });
  assert.deepEqual(getSwaResource(getApplication(config, 'blog'), 'preview'), {
    swaName: 'blog-static-web-app',
    resourceGroup: 'blog-swa-rg',
  });
  assert.deepEqual(getSwaResource(getApplication(config, 'blog'), 'cleanup'), {
    swaName: 'blog-static-web-app',
    resourceGroup: 'blog-swa-rg',
  });
  assert.throws(
    () => getSwaResource(getApplication(config, 'blog'), 'production-preview'),
    /Unsupported SWA resource operation/,
  );
  assert.throws(() => getApplication(config, 'unknown-app'));
});

test('app-only deployment intents carry no provisioning or Bicep data while infrastructure parameters retain guardrails', () => {
  const bicep = buildBicepParameters(
    config,
    getApplication(config, 'family-quest'),
    headSha,
  );
  assert.equal(
    bicep.deploymentName,
    `family-quest.main.${headSha.slice(0, 7)}`,
  );
  assert.equal(bicep.parameters.dailyQuotaGb, '0.05');
  assert.equal(bicep.parameters.appInsightsSamplingPercentage, '50');

  const intents = createDeploymentIntents({
    config,
    manifest: pushManifest(),
  });
  for (const intent of intents) {
    assert.equal(Object.hasOwn(intent, 'provision'), false);
    assert.equal(Object.hasOwn(intent, 'bicep'), false);
    assert.equal(intent.infraChanged, false);
  }
});

test('deployment intents derive only manifest deployable and eligible applications', () => {
  const mainIntents = createDeploymentIntents({
    config,
    manifest: pushManifest(),
  });
  assert.deepEqual(
    mainIntents.map((intent) => intent.app),
    ['blog'],
  );

  const unauthorized = createDeploymentIntents({
    config,
    manifest: pushManifest(),
  });
  assert.equal(
    unauthorized.find((intent) => intent.app === 'family-quest'),
    undefined,
  );

  const authorized = createDeploymentIntents({
    config,
    manifest: pushManifest({ infrastructureChanged: true }),
    authorization: {
      FAMILY_QUEST_DEPLOYMENT_AUTHORIZED: 'true',
      'resourceExists:family-quest': true,
    },
  });
  assert.deepEqual(
    authorized.map((intent) => intent.app),
    ['blog', 'family-quest'],
  );
  const authorizedFq = authorized.find(
    (intent) => intent.app === 'family-quest',
  );
  assert.equal(authorizedFq.credentialProfile, 'isolated');
  assert.equal(authorizedFq.environmentName, 'family-quest-production');
  assert.equal(authorizedFq.requiresResourceReadiness, true);
  assert.equal(authorizedFq.cleanupEnabled, false);
  assert.equal(authorizedFq.infraChanged, true);
  assert.equal(Object.hasOwn(authorizedFq, 'provision'), false);
  assert.equal(Object.hasOwn(authorizedFq, 'bicep'), false);

  const prIntents = createDeploymentIntents({
    config,
    manifest: prManifest(),
    pr: {
      state: 'OPEN',
      number: 42,
      baseRef: 'main',
      headSha,
    },
  });
  assert.deepEqual(
    prIntents.map((intent) => intent.app),
    ['blog'],
  );
  assert.equal(prIntents[0].deployEnvironment, '42');
  assert.equal(prIntents[0].resource.swaName, mainIntents[0].resource.swaName);
  assert.equal(
    prIntents[0].resource.resourceGroup,
    mainIntents[0].resource.resourceGroup,
  );
  assert.equal(prIntents[0].buildConfiguration, 'staging');

  assert.throws(() =>
    createDeploymentIntents({
      config,
      manifest: prManifest(),
      pr: { state: 'CLOSED', number: 42, baseRef: 'main', headSha },
    }),
  );
  assert.throws(() =>
    createDeploymentIntents({
      config,
      manifest: prManifest(),
      pr: {
        state: 'OPEN',
        number: 42,
        baseRef: 'main',
        headSha: 'a'.repeat(40),
      },
    }),
  );
  assert.throws(() =>
    createDeploymentIntents({
      config,
      manifest: pushManifest({ deployableProjects: ['not-registered'] }),
    }),
  );
  assert.deepEqual(
    createArtifactBuildPlan({ config, manifest: pushManifest() }).map(
      (item) => item.app,
    ),
    ['blog', 'family-quest'],
  );
  assert.deepEqual(
    createCleanupIntents({ config }).map((item) => item.app),
    ['blog', 'bb-score', 'bullet-journal'],
  );
});

test('packaging applies the configured artifact policy and computes a digest', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-artifact-'));
  try {
    const appRoot = join(dir, 'app');
    const browser = join(appRoot, 'browser');
    mkdirSync(browser, { recursive: true });
    writeFileSync(join(browser, 'index.html'), '<html></html>\n');
    writeFileSync(
      join(browser, 'staticwebapp.config.json'),
      JSON.stringify({
        navigationFallback: { rewrite: '/index.html', exclude: ['/api/*'] },
        platform: { apiRuntime: 'node:22' },
      }),
    );

    const defaultSummary = packageApplicationArtifact({
      config,
      app: getApplication(config, 'blog'),
      appRoot,
      outputDir: join(dir, 'out-default'),
      event: 'push',
    });
    assert.equal(defaultSummary.policy, 'default');
    assert.equal(defaultSummary.totalFiles, 2);
    assert.match(defaultSummary.digest, /^[0-9a-f]{64}$/);

    const familyQuest = packageApplicationArtifact({
      config,
      app: getApplication(config, 'family-quest'),
      appRoot,
      outputDir: join(dir, 'out-fq'),
      event: 'pull_request',
    });
    assert.equal(familyQuest.policy, 'family-quest');
    assert.equal(familyQuest.apiIncluded, false);

    mkdirSync(join(appRoot, 'api'), { recursive: true });
    writeFileSync(join(appRoot, 'api', 'handler.js'), 'module.exports = {};\n');
    const productionFq = packageApplicationArtifact({
      config,
      app: getApplication(config, 'family-quest'),
      appRoot,
      outputDir: join(dir, 'out-fq-prod'),
      event: 'push',
    });
    assert.equal(productionFq.apiIncluded, true);
    assert.equal(productionFq.apiFiles, 1);
    assert.notEqual(productionFq.digest, familyQuest.digest);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('retry and readiness helpers bound attempts and enforce HTTPS', async () => {
  let calls = 0;
  const result = await runWithRetries(
    async (attempt) => {
      calls += 1;
      if (attempt < 3) {
        throw new Error('transient');
      }
      return 'ok';
    },
    { attempts: 3, delayMs: 0, sleep: async () => {} },
  );
  assert.equal(result, 'ok');
  assert.equal(calls, 3);

  await assert.rejects(
    runWithRetries(
      async () => {
        throw new Error('permanent');
      },
      { attempts: 2, delayMs: 0, sleep: async () => {} },
    ),
    /failed after 2 attempts/,
  );
  await assert.rejects(
    runWithRetries(async () => 'once', { attempts: 0 }),
    /positive integer/,
  );

  let fetches = 0;
  const ready = await checkUrlReadiness({
    url: 'https://example.test',
    attempts: 3,
    delayMs: 0,
    sleep: async () => {},
    fetchImpl: async () => {
      fetches += 1;
      return { status: fetches >= 2 ? 200 : 503 };
    },
  });
  assert.equal(ready.attempts, 2);
  await assert.rejects(
    checkUrlReadiness({
      url: 'http://example.test',
      attempts: 1,
    }),
    /must use HTTPS/,
  );
  await assert.rejects(
    checkUrlReadiness({
      url: 'https://example.test',
      attempts: 2,
      delayMs: 0,
      sleep: async () => {},
      fetchImpl: async () => ({ status: 500 }),
    }),
    /did not become reachable/,
  );
});

test('cleanup plan is idempotent and excludes disabled applications', () => {
  const blogPlan = buildPreviewCleanupPlan({
    app: getApplication(config, 'blog'),
    prNumber: 42,
  });
  assert.equal(blogPlan.skip, false);
  assert.equal(blogPlan.environmentName, '42');
  assert.equal(
    evaluateCleanupPlan({ plan: blogPlan, environmentCount: 0 }).delete,
    false,
  );
  assert.equal(
    evaluateCleanupPlan({ plan: blogPlan, environmentCount: 1 }).delete,
    true,
  );
  assert.throws(() =>
    evaluateCleanupPlan({ plan: blogPlan, environmentCount: -1 }),
  );
  assert.equal(blogPlan.swaName, 'blog-static-web-app');
  assert.equal(blogPlan.resourceGroup, 'blog-swa-rg');
  assert.notEqual(blogPlan.environmentName, 'production');

  const fqPlan = buildPreviewCleanupPlan({
    app: getApplication(config, 'family-quest'),
    prNumber: 42,
  });
  assert.equal(fqPlan.skip, true);
  assert.equal(
    evaluateCleanupPlan({ plan: fqPlan, environmentCount: 3 }).delete,
    false,
  );
});

test('CLI modes emit plans and the shared actions wire the tested scripts', () => {
  const manifestPath = join(
    workspaceRoot,
    '.github',
    'deployment',
    'apps.json',
  );
  assert.equal(JSON.parse(readFileSync(manifestPath, 'utf8')).schemaVersion, 1);

  const script = fileURLToPath(new URL('./config.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, 'cleanup-intents'], {
    cwd: workspaceRoot,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const cleanupIntents = JSON.parse(result.stdout);
  assert.deepEqual(
    cleanupIntents.map((item) => item.app),
    ['blog', 'bb-score', 'bullet-journal'],
  );
  assert.deepEqual(
    cleanupIntents.map(({ swaName, resourceGroup }) => ({
      swaName,
      resourceGroup,
    })),
    [
      { swaName: 'blog-static-web-app', resourceGroup: 'blog-swa-rg' },
      {
        swaName: 'bb-score-static-web-app',
        resourceGroup: 'bb-score-swa-rg',
      },
      {
        swaName: 'bullet-journal-static-web-app',
        resourceGroup: 'bullet-journal-swa-rg',
      },
    ],
  );

  for (const action of [
    'prepare-app-artifact',
    'deploy-app-artifact',
    'cleanup-preview',
  ]) {
    const actionYml = readFileSync(
      join(workspaceRoot, '.github', 'actions', action, 'action.yml'),
      'utf8',
    );
    assert.match(actionYml, /using: 'composite'/);
    assert.match(actionYml, /scripts\/deployment\//);
    assert.doesNotMatch(actionYml, /family-quest|blog|bullet-journal|bb-score/);
  }

  const deployAction = readFileSync(
    join(
      workspaceRoot,
      '.github',
      'actions',
      'deploy-app-artifact',
      'action.yml',
    ),
    'utf8',
  );
  assert.match(
    deployAction,
    /azure\/login@dd104cccd42cbd608de2c6d3d0c5822097a29b4e/,
  );
  assert.match(deployAction, /scripts\/deployment\/retry\.mjs/);
  assert.match(deployAction, /scripts\/deployment\/readiness\.mjs/);
  assert.match(deployAction, /::add-mask::/);
  assert.match(deployAction, /Normal application deployments are app-only/);
  assert.doesNotMatch(deployAction, /az deployment sub create/);
  assert.doesNotMatch(deployAction, /provisioning-authorized/);
});

test('app-only target CLI resolves the existing SWA for native preview and production without provisioning', () => {
  const script = fileURLToPath(new URL('./config.mjs', import.meta.url));
  const preview = spawnSync(
    process.execPath,
    [
      script,
      'provisioning-plan',
      '--app',
      'blog',
      '--event',
      'pull_request',
      '--pr',
      '42',
      '--sha',
      headSha,
      '--workspace-root',
      workspaceRoot,
    ],
    { cwd: workspaceRoot, encoding: 'utf8' },
  );
  assert.equal(preview.status, 0, preview.stderr);
  const previewPlan = JSON.parse(preview.stdout);
  assert.equal(previewPlan.appOnly, true);
  assert.equal(previewPlan.infrastructureProvisioning, false);
  assert.equal(previewPlan.deployEnvironment, '42');
  assert.equal(previewPlan.swaName, 'blog-static-web-app');
  assert.equal(previewPlan.resourceGroup, 'blog-swa-rg');
  assert.equal(Object.hasOwn(previewPlan, 'template'), false);

  const production = spawnSync(
    process.execPath,
    [
      script,
      'provisioning-plan',
      '--app',
      'blog',
      '--event',
      'push',
      '--sha',
      headSha,
      '--workspace-root',
      workspaceRoot,
    ],
    { cwd: workspaceRoot, encoding: 'utf8' },
  );
  assert.equal(production.status, 0, production.stderr);
  const productionPlan = JSON.parse(production.stdout);
  assert.equal(productionPlan.appOnly, true);
  assert.equal(productionPlan.infrastructureProvisioning, false);
  assert.equal(productionPlan.deployEnvironment, 'production');
  assert.equal(productionPlan.swaName, previewPlan.swaName);
  assert.equal(productionPlan.resourceGroup, previewPlan.resourceGroup);
});
