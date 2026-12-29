import assert from 'node:assert/strict';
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
import { parseGithubOutput } from '../ci/github-output.mjs';
import { runNodeCli } from '../ci/test-helpers.mjs';
import {
  closeEvent,
  headSha,
  openPrState,
  prContext,
  prManifest,
  pushContext,
  pushManifest,
  writeScenario,
} from './test-fixtures.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const routeScript = join(
  workspaceRoot,
  'scripts/deployment/route-deployment.mjs',
);
const revalidateScript = join(
  workspaceRoot,
  'scripts/deployment/revalidate-route.mjs',
);
const lifecycleScript = join(
  workspaceRoot,
  'scripts/deployment/preview-lifecycle.mjs',
);
const provenanceScript = join(
  workspaceRoot,
  'scripts/deployment/deployment-provenance.mjs',
);

test('actual route CLI project bindings feed operation-specific CLI validators end to end', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workflow-inputs-'));
  try {
    const prDir = join(dir, 'pr');
    mkdirSync(prDir, { recursive: true });
    writeScenario(prDir, prManifest({ runId: 77 }), prContext(), openPrState());
    const prOutput = join(prDir, 'route-output.txt');
    const prRoute = runNodeCli(routeScript, [
      'route',
      '--manifest',
      join(prDir, 'manifest.json'),
      '--context-file',
      join(prDir, 'context.json'),
      '--pr-state-file',
      join(prDir, 'pr.json'),
      '--workspace-root',
      workspaceRoot,
      '--github-output',
      prOutput,
    ]);
    assert.equal(prRoute.status, 0, prRoute.stderr);
    const routeOutput = parseGithubOutput(readFileSync(prOutput, 'utf8'));
    const projectBinding = JSON.parse(routeOutput.project_blog);
    const previewBinding = projectBinding.preview;
    assert.equal(previewBinding.authorized, true);
    assert.equal(previewBinding.environmentName, 'blog-preview');
    assert.equal(previewBinding.deployEnvironment, '42');
    assert.equal(previewBinding.swaName, 'blog-static-web-app');
    assert.equal(previewBinding.resourceGroup, 'blog-swa-rg');
    assert.equal('preview' in previewBinding, false);
    const previewRevalidated = runNodeCli(revalidateScript, [
      'route',
      '--app',
      'blog',
      '--operation',
      'preview',
      '--binding',
      JSON.stringify(previewBinding),
      '--manifest',
      join(prDir, 'manifest.json'),
      '--context-file',
      join(prDir, 'context.json'),
      '--pr-state-file',
      join(prDir, 'pr.json'),
      '--workspace-root',
      workspaceRoot,
    ]);
    assert.equal(previewRevalidated.status, 0, previewRevalidated.stderr);
    assert.equal(JSON.parse(previewRevalidated.stdout).validated, true);

    const closeDir = join(dir, 'close');
    mkdirSync(closeDir, { recursive: true });
    const close = closeEvent();
    writeFileSync(join(closeDir, 'context.json'), JSON.stringify(close));
    const closeOutput = join(closeDir, 'route-output.txt');
    const closeRoute = runNodeCli(routeScript, [
      'cleanup',
      '--context-file',
      join(closeDir, 'context.json'),
      '--workspace-root',
      workspaceRoot,
      '--github-output',
      closeOutput,
    ]);
    assert.equal(closeRoute.status, 0, closeRoute.stderr);
    const closeRouteOutput = parseGithubOutput(
      readFileSync(closeOutput, 'utf8'),
    );
    const cleanupBinding = JSON.parse(closeRouteOutput.project_blog).cleanup;
    assert.equal(cleanupBinding.deployEnvironment, '42');
    assert.equal(cleanupBinding.swaName, previewBinding.swaName);
    assert.equal(cleanupBinding.resourceGroup, previewBinding.resourceGroup);
    assert.notEqual(
      cleanupBinding.environmentName,
      previewBinding.environmentName,
    );
    const cleanupLive = join(closeDir, 'live.json');
    writeFileSync(
      cleanupLive,
      JSON.stringify({
        number: 42,
        state: 'closed',
        base: {
          ref: 'main',
          repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
        },
        head: {
          sha: headSha,
          repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
        },
      }),
    );
    const cleanupRevalidated = runNodeCli(revalidateScript, [
      'cleanup',
      '--app',
      'blog',
      '--operation',
      'cleanup',
      '--binding',
      JSON.stringify(cleanupBinding),
      '--context-file',
      join(closeDir, 'context.json'),
      '--pr-state-file',
      cleanupLive,
      '--workspace-root',
      workspaceRoot,
    ]);
    assert.equal(cleanupRevalidated.status, 0, cleanupRevalidated.stderr);
    assert.equal(JSON.parse(cleanupRevalidated.stdout).validated, true);

    const pushDir = join(dir, 'push');
    mkdirSync(pushDir, { recursive: true });
    writeScenario(pushDir, pushManifest(), pushContext());
    const pushOutput = join(pushDir, 'route-output.txt');
    const pushRoute = runNodeCli(routeScript, [
      'route',
      '--manifest',
      join(pushDir, 'manifest.json'),
      '--context-file',
      join(pushDir, 'context.json'),
      '--current-main-sha',
      headSha,
      '--workspace-root',
      workspaceRoot,
      '--github-output',
      pushOutput,
    ]);
    assert.equal(pushRoute.status, 0, pushRoute.stderr);
    const pushRouteOutput = parseGithubOutput(readFileSync(pushOutput, 'utf8'));
    const productionBinding = JSON.parse(
      pushRouteOutput.project_blog,
    ).production;
    assert.equal(productionBinding.deployEnvironment, 'production');
    assert.equal(productionBinding.swaName, previewBinding.swaName);
    assert.equal(productionBinding.resourceGroup, previewBinding.resourceGroup);
    assert.notEqual(
      productionBinding.environmentName,
      previewBinding.environmentName,
    );
    const productionRevalidated = runNodeCli(revalidateScript, [
      'route',
      '--app',
      'blog',
      '--operation',
      'production',
      '--binding',
      JSON.stringify(productionBinding),
      '--manifest',
      join(pushDir, 'manifest.json'),
      '--context-file',
      join(pushDir, 'context.json'),
      '--current-main-sha',
      headSha,
      '--workspace-root',
      workspaceRoot,
    ]);
    assert.equal(productionRevalidated.status, 0, productionRevalidated.stderr);
    assert.equal(JSON.parse(productionRevalidated.stdout).validated, true);

    const repo = 'peterjokumsen/peterjokumsen-nx-workspace';
    const openLive = join(prDir, 'live-open.json');
    writeFileSync(
      openLive,
      JSON.stringify({
        number: 42,
        state: 'open',
        base: { ref: 'main', repo: { full_name: repo } },
        head: { sha: headSha, repo: { full_name: repo } },
      }),
    );
    const authorize = runNodeCli(lifecycleScript, [
      'authorize-deploy',
      '--workspace-root',
      workspaceRoot,
      '--app',
      'blog',
      '--binding',
      JSON.stringify(previewBinding),
      '--manifest',
      join(prDir, 'manifest.json'),
      '--context-file',
      join(prDir, 'context.json'),
      '--pr-number',
      '42',
      '--live-state-file',
      openLive,
    ]);
    assert.equal(authorize.status, 0, authorize.stderr);
    assert.equal(JSON.parse(authorize.stdout).decision, 'deploy');

    const cleanupPlan = runNodeCli(lifecycleScript, [
      'cleanup-plan',
      '--workspace-root',
      workspaceRoot,
      '--app',
      'blog',
      '--binding',
      JSON.stringify(cleanupBinding),
      '--context-file',
      join(closeDir, 'context.json'),
      '--pr-number',
      '42',
      '--live-state-file',
      cleanupLive,
    ]);
    assert.equal(cleanupPlan.status, 0, cleanupPlan.stderr);
    assert.equal(JSON.parse(cleanupPlan.stdout).decision, 'cleanup_closed');

    const provenanceFile = join(prDir, 'provenance.json');
    const provenanceInit = runNodeCli(provenanceScript, [
      'init',
      '--path',
      provenanceFile,
      '--app',
      'blog',
      '--pr-number',
      '42',
      '--head-sha',
      previewBinding.headSha,
      '--sha',
      previewBinding.artifactSha,
      '--run-id',
      String(previewBinding.runId),
      '--swa-name',
      'blog-preview-static-web-app',
      '--resource-group',
      'blog-preview-swa-rg',
    ]);
    assert.equal(provenanceInit.status, 0, provenanceInit.stderr);
    const provenanceMutation = runNodeCli(provenanceScript, [
      'mutating',
      '--path',
      provenanceFile,
    ]);
    assert.equal(provenanceMutation.status, 0, provenanceMutation.stderr);
    const reconcile = runNodeCli(lifecycleScript, [
      'reconcile',
      '--workspace-root',
      workspaceRoot,
      '--app',
      'blog',
      '--binding',
      JSON.stringify(previewBinding),
      '--pr-number',
      '42',
      '--live-state-file',
      cleanupLive,
      '--provenance-file',
      provenanceFile,
      '--deploy-outcome',
      'success',
      '--authorization-decision',
      'deploy',
    ]);
    assert.equal(reconcile.status, 0, reconcile.stderr);
    assert.equal(JSON.parse(reconcile.stdout).decision, 'cleanup_closed');

    const wrong = runNodeCli(revalidateScript, [
      'route',
      '--app',
      'blog',
      '--operation',
      'preview',
      '--binding',
      JSON.stringify(projectBinding),
      '--manifest',
      join(prDir, 'manifest.json'),
      '--context-file',
      join(prDir, 'context.json'),
      '--pr-state-file',
      join(prDir, 'pr.json'),
      '--workspace-root',
      workspaceRoot,
    ]);
    assert.notEqual(wrong.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
