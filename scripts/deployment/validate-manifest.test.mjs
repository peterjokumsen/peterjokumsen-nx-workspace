import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCiManifest } from '../ci/affected-manifest.mjs';
import {
  cleanupTempDir,
  makeTempDir,
  runNodeCli,
} from '../ci/test-helpers.mjs';
import { baseSha, headSha, prManifest } from './test-fixtures.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const scriptPath = `${workspaceRoot}/scripts/deployment/validate-manifest.mjs`;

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
    assert.equal(parsed.validated, true);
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
    assert.equal(parsed.validated, false);
    assert.deepEqual(parsed.matrixIsolatedDisplay, []);

    writeScenario(dir, pushManifest(), pushContext());
    parsed = validate(dir, ['--current-main-sha', 'f'.repeat(40)]);
    assert.equal(parsed.eligible, false);
    assert.equal(parsed.validated, false);
    assert.deepEqual(parsed.matrixIsolatedDisplay, []);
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
    assert.equal(parsed.validated, false);
    assert.deepEqual(parsed.matrixIsolatedDisplay, []);
  } finally {
    cleanupTempDir(dir);
  }
});

test('valid PRs keep isolated previews gated and stale PRs produce no display rows', () => {
  const dir = makeTempDir('vm-');
  try {
    const manifest = prManifest({ runId: 77 });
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
        head: { sha: headSha },
      },
    );
    const valid = validate(dir, [
      '--authorization',
      JSON.stringify({ FAMILY_QUEST_DEPLOYMENT_AUTHORIZED: 'true' }),
    ]);
    assert.equal(valid.validated, true);
    assert.deepEqual(
      valid.matrix.map((item) => item.app),
      ['blog'],
    );
    assert.deepEqual(valid.matrixIsolated, []);
    assert.equal(valid.matrixIsolatedDisplay[0].label, 'Deploy family-quest');
    assert.equal(valid.matrixIsolatedDisplay[0].deployEnabled, false);
    assert.equal(valid.matrixIsolatedDisplay[0].environmentName, '');

    const statePath = join(dir, 'pr.json');
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    state.head.sha = 'a'.repeat(40);
    writeFileSync(statePath, JSON.stringify(state));
    const parsed = validate(dir);
    assert.equal(parsed.eligible, false);
    assert.equal(parsed.validated, false);
    assert.deepEqual(parsed.matrixIsolatedDisplay, []);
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
    assert.equal(parsed.validated, true);
    assert.deepEqual(parsed.matrix, []);
    assert.deepEqual(parsed.matrixIsolated, []);
    assert.deepEqual(parsed.matrixIsolatedDisplay, [
      {
        app: '',
        label: 'No affected isolated applications',
        deployEnabled: false,
        environmentName: '',
        deployEnvironment: '',
        infraChanged: false,
      },
    ]);
  } finally {
    cleanupTempDir(dir);
  }
});

test('gated isolated apps are named without becoming deployment intents', () => {
  const dir = makeTempDir('vm-');
  try {
    writeScenario(
      dir,
      pushManifest({
        affectedProjects: ['blog', 'family-quest'],
        deployableProjects: ['blog', 'family-quest'],
        infrastructureChanged: true,
      }),
      pushContext(),
    );
    for (const authorization of [
      {},
      { FAMILY_QUEST_DEPLOYMENT_AUTHORIZED: 'false' },
      { FAMILY_QUEST_DEPLOYMENT_AUTHORIZED: true },
    ]) {
      const parsed = validate(dir, [
        '--current-main-sha',
        headSha,
        '--authorization',
        JSON.stringify(authorization),
      ]);
      assert.equal(parsed.validated, true);
      assert.equal(parsed.eligible, true);
      assert.deepEqual(
        parsed.matrix.map((item) => item.app),
        ['blog'],
      );
      assert.deepEqual(parsed.matrixIsolated, []);
      assert.deepEqual(parsed.matrixIsolatedDisplay, [
        {
          app: 'family-quest',
          label: 'Deploy family-quest',
          deployEnabled: false,
          environmentName: '',
          deployEnvironment: '',
          infraChanged: false,
        },
      ]);
    }
    const authorized = validate(dir, [
      '--current-main-sha',
      headSha,
      '--authorization',
      JSON.stringify({ FAMILY_QUEST_DEPLOYMENT_AUTHORIZED: 'true' }),
    ]);
    assert.equal(authorized.matrixIsolated.length, 1);
    assert.deepEqual(authorized.matrixIsolatedDisplay, [
      {
        app: 'family-quest',
        label: 'Deploy family-quest',
        deployEnabled: true,
        environmentName: 'family-quest-production',
        deployEnvironment: 'production',
        infraChanged: true,
      },
    ]);
  } finally {
    cleanupTempDir(dir);
  }
});

test('gated-only manifests are valid but authorize no deployment', () => {
  const dir = makeTempDir('vm-');
  try {
    writeScenario(
      dir,
      pushManifest({
        affectedProjects: ['family-quest'],
        deployableProjects: ['family-quest'],
      }),
      pushContext(),
    );
    const githubOutput = join(dir, 'github-output.txt');
    const parsed = validate(dir, [
      '--current-main-sha',
      headSha,
      '--github-output',
      githubOutput,
    ]);
    const output = Object.fromEntries(
      readFileSync(githubOutput, 'utf8')
        .trim()
        .split('\n')
        .map((line) => [
          line.slice(0, line.indexOf('=')),
          line.slice(line.indexOf('=') + 1),
        ]),
    );
    assert.equal(output.validated, 'true');
    assert.equal(output.eligible, 'false');
    assert.deepEqual(JSON.parse(output.matrix_isolated), []);
    assert.deepEqual(
      JSON.parse(output.matrix_isolated_display),
      parsed.matrixIsolatedDisplay,
    );
    assert.equal(parsed.validated, true);
    assert.equal(parsed.eligible, false);
    assert.deepEqual(parsed.matrix, []);
    assert.deepEqual(parsed.matrixIsolated, []);
    assert.equal(parsed.matrixIsolatedDisplay[0].label, 'Deploy family-quest');
    assert.equal(parsed.matrixIsolatedDisplay[0].deployEnabled, false);
  } finally {
    cleanupTempDir(dir);
  }
});
