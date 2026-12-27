import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CI_WORKFLOW_PATH,
  MANIFEST_ARTIFACT_NAME,
} from './affected-manifest.mjs';
import { jobBlock } from './workflow-fixtures.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const ci = readFileSync(join(workspaceRoot, CI_WORKFLOW_PATH), 'utf8');
const packageJson = JSON.parse(
  readFileSync(join(workspaceRoot, 'package.json'), 'utf8'),
);
const ciContractsProject = JSON.parse(
  readFileSync(join(workspaceRoot, 'tools', 'ci', 'project.json'), 'utf8'),
);

test('CI preserves required check identities and exactly seven repository lint checks', () => {
  assert.match(ci, /^name: 'CI'$/m);
  assert.match(ci, /name: 'Repository checks 🔎'/);
  assert.match(ci, /name: 'Nx project checks 🧪'/);
  assert.doesNotMatch(ci, /editorconfig/i);

  const lint = jobBlock(ci, 'lint');
  for (const id of [
    'markdown',
    'spell',
    'copy_paste',
    'shell',
    'actions',
    'yaml',
    'secrets',
  ]) {
    assert.match(lint, new RegExp(`id: ${id}\\n`));
    assert.match(lint, /continue-on-error: true/);
  }
  assert.equal(
    (lint.match(/continue-on-error: true/g) ?? []).length,
    7,
    'Exactly seven repository checks should be executed with independent outcomes.',
  );
  assert.match(lint, /GITHUB_STEP_SUMMARY/);
  assert.match(lint, /::error title=Repository check failed::/);
  assert.match(lint, /No secret-scan details are copied into this summary/);
});

test('affected discovery is fail-closed, calculated once and CI opt-in E2E is target-driven', () => {
  const prepare = jobBlock(ci, 'prepare_affected');
  const checks = jobBlock(ci, 'test_and_lint');
  assert.equal((ci.match(/nx show projects --affected/g) ?? []).length, 1);
  assert.match(
    prepare,
    /nx show projects --affected --base="\$BASE_SHA" --head="\$HEAD_SHA"/,
  );
  assert.doesNotMatch(ci, /2>\/dev\/null \|\| true/);
  assert.match(prepare, /nx show projects --with-target ci-e2e/);
  assert.match(checks, /pnpm exec nx run "\$p:ci-e2e"/);
  assert.doesNotMatch(ci, /family-quest/);
  assert.doesNotMatch(ci, /bb-score/);
  assert.doesNotMatch(ci, /bullet-journal/);
  assert.match(checks, /pnpm exec nx format:check/);
  assert.match(checks, /--configuration=ci/);
});

test('only the family-quest project opts in to CI E2E', () => {
  const apps = ['blog', 'bb-score', 'bullet-journal', 'family-quest'];
  for (const app of apps) {
    const project = JSON.parse(
      readFileSync(join(workspaceRoot, 'apps', app, 'project.json'), 'utf8'),
    );
    const hasCiE2e = Object.hasOwn(project.targets ?? {}, 'ci-e2e');
    assert.equal(hasCiE2e, app === 'family-quest');
    if (hasCiE2e) {
      assert.match(
        project.targets['ci-e2e'].options.command,
        /google-chrome --version/,
      );
      assert.match(
        project.targets['ci-e2e'].options.command,
        /family-quest:e2e/,
      );
      assert.doesNotMatch(
        project.targets['ci-e2e'].options.command,
        /playwright install/,
      );
    }
  }
});

test('CI publishes a versioned manifest only after successful checks', () => {
  const publish = jobBlock(ci, 'publish_manifest');
  assert.match(
    publish,
    /needs: \[lint, test_and_lint, prepare_affected, build_artifacts\]/,
  );
  assert.match(publish, /if: success\(\)/);
  assert.match(publish, /scripts\/ci\/affected-manifest\.mjs create/);
  assert.match(
    publish,
    /actions\/upload-artifact@330a01c490aca151604b8cf639adc76d48f6c5d4 # v7/,
  );
  assert.match(publish, new RegExp(`name: ${MANIFEST_ARTIFACT_NAME}`));
  assert.match(publish, /if-no-files-found: error/);
  assert.match(publish, /GITHUB_STEP_SUMMARY/);
});

test('generic Nx CI contract target runs deployment and workflow contract suites', () => {
  assert.equal(ciContractsProject.name, 'ci-contracts');
  assert.equal(ciContractsProject.targets.test.executor, 'nx:run-commands');
  const inputs = ciContractsProject.targets.test.inputs.join(' ');
  assert.match(inputs, /scripts\/\*\*\/\*/);
  assert.match(inputs, /\.biceps\/\*\*\/\*/);
  assert.match(inputs, /\.github\/workflows\/\*\*\/\*/);
  assert.match(inputs, /apps\/\*\/project\.json/);

  const script = packageJson.scripts['test:ci-contracts'];
  assert.match(script, /scripts\/ci\/\*\.test\.mjs/);
  assert.match(script, /family-quest-deployment-gate\.test\.mjs/);
  assert.match(script, /family-quest-swa-artifact\.test\.mjs/);
  assert.match(script, /family-quest-workflow\.test\.mjs/);
});
