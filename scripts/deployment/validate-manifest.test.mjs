import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCiManifest } from '../ci/affected-manifest.mjs';
import {
  cleanupTempDir,
  makeTempDir,
  runNodeCli,
} from '../ci/test-helpers.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const scriptPath = `${workspaceRoot}/scripts/deployment/validate-manifest.mjs`;
const baseSha = '1'.repeat(40);
const headSha = '2'.repeat(40);
const mergeSha = '3'.repeat(40);

function runCli(args, env = {}) {
  return runNodeCli(scriptPath, args, env);
}

function pushManifest(overrides = {}) {
  return createCiManifest({
    runId: 99,
    runAttempt: 1,
    event: 'push',
    sha: headSha,
    baseSha,
    headSha,
    ref: 'refs/heads/main',
    branch: 'main',
    affectedProjects: ['blog'],
    deployableProjects: ['blog'],
    infrastructureChanged: false,
    ...overrides,
  });
}

function writeScenario(dir, manifest, context, prState) {
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest)}\n`);
  writeFileSync(join(dir, 'context.json'), `${JSON.stringify(context)}\n`);
  if (prState) {
    writeFileSync(join(dir, 'pr.json'), `${JSON.stringify(prState)}\n`);
  }
}

function validate(dir, extraArgs = []) {
  const args = [
    '--manifest',
    join(dir, 'manifest.json'),
    '--context-file',
    join(dir, 'context.json'),
    '--workspace-root',
    workspaceRoot,
    ...extraArgs,
  ];
  if (existsSync(join(dir, 'pr.json'))) {
    args.push('--pr-state-file', join(dir, 'pr.json'));
  }
  return JSON.parse(runCli(args).stdout);
}

function pushContext(overrides = {}) {
  return {
    workflow_run: {
      id: 99,
      run_attempt: 1,
      conclusion: 'success',
      event: 'push',
      head_sha: headSha,
      head_branch: 'main',
    },
    repository: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
    ...overrides,
  };
}

test('validate-manifest accepts a successful current push CI run', () => {
  const dir = makeTempDir('vm-');
  try {
    writeScenario(dir, pushManifest(), pushContext());
    const parsed = validate(dir, ['--current-main-sha', headSha]);
    assert.equal(parsed.eligible, true);
    assert.deepEqual(
      parsed.matrixShared.map((item) => item.app),
      ['blog'],
    );
  } finally {
    cleanupTempDir(dir);
  }
});

test('validate-manifest rejects failed, stale and unauthorized contexts', () => {
  const dir = makeTempDir('vm-');
  try {
    writeScenario(
      dir,
      pushManifest(),
      pushContext({
        workflow_run: {
          id: 99,
          run_attempt: 1,
          conclusion: 'failure',
          event: 'push',
          head_sha: headSha,
          head_branch: 'main',
        },
      }),
    );
    let parsed = validate(dir, ['--current-main-sha', headSha]);
    assert.equal(parsed.eligible, false);

    writeScenario(dir, pushManifest(), pushContext());
    parsed = validate(dir, ['--current-main-sha', 'f'.repeat(40)]);
    assert.equal(parsed.eligible, false);
    assert.match(parsed.reason, /superseded/i);

    writeScenario(
      dir,
      pushManifest({
        affectedProjects: ['not-registered'],
        deployableProjects: ['not-registered'],
      }),
      pushContext(),
    );
    parsed = validate(dir, ['--current-main-sha', headSha]);
    assert.equal(parsed.eligible, false);
  } finally {
    cleanupTempDir(dir);
  }
});

test('validate-manifest rejects a stale pull request head', () => {
  const dir = makeTempDir('vm-');
  try {
    const manifest = createCiManifest({
      runId: 77,
      runAttempt: 1,
      event: 'pull_request',
      sha: mergeSha,
      baseSha,
      headSha,
      ref: 'refs/pull/42/merge',
      branch: 'feature-branch',
      affectedProjects: ['blog'],
      deployableProjects: ['blog'],
      infrastructureChanged: false,
      pr: {
        number: 42,
        baseRef: 'main',
        headRef: 'feature-branch',
        baseSha,
        headSha,
      },
    });
    writeScenario(
      dir,
      manifest,
      {
        workflow_run: {
          id: 77,
          run_attempt: 1,
          conclusion: 'success',
          event: 'pull_request',
          head_sha: headSha,
          head_branch: 'feature-branch',
          pull_requests: [{ number: 42 }],
        },
        repository: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
      },
      {
        number: 42,
        state: 'OPEN',
        base: { ref: 'main' },
        head: { sha: 'a'.repeat(40) },
      },
    );
    const parsed = validate(dir);
    assert.equal(parsed.eligible, false);
    assert.match(parsed.reason, /stale/i);
  } finally {
    cleanupTempDir(dir);
  }
});

test('validate-manifest handles an empty eligible manifest', () => {
  const dir = makeTempDir('vm-');
  try {
    writeScenario(
      dir,
      pushManifest({ affectedProjects: [], deployableProjects: [] }),
      pushContext(),
    );
    const parsed = validate(dir, ['--current-main-sha', headSha]);
    assert.equal(parsed.eligible, false);
    assert.match(parsed.reason, /No eligible/i);
    assert.deepEqual(parsed.matrix, []);
  } finally {
    cleanupTempDir(dir);
  }
});
