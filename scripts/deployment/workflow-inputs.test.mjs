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
