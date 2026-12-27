import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CI_WORKFLOW_PATH,
  EXPECTED_REPOSITORY,
  MANIFEST_ARTIFACT_NAME,
  MANIFEST_SCHEMA_VERSION,
  createCiManifest,
  intersectProjects,
  listApplicationProjects,
  parseJsonProjectList,
  parseNxProjectList,
  validateCiManifest,
} from './affected-manifest.mjs';

const scriptPath = fileURLToPath(
  new URL('./affected-manifest.mjs', import.meta.url),
);
const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));

const baseSha = '1'.repeat(40);
const headSha = '2'.repeat(40);
const mergeSha = '3'.repeat(40);

function pushInput(overrides = {}) {
  return {
    runId: 12345,
    runAttempt: 1,
    event: 'push',
    sha: headSha,
    baseSha,
    headSha,
    ref: 'refs/heads/main',
    branch: 'main',
    affectedProjects: ['blog', 'ts-utils'],
    deployableProjects: ['blog'],
    infrastructureChanged: false,
    ...overrides,
  };
}

function prInput(overrides = {}) {
  return {
    ...pushInput({
      event: 'pull_request',
      sha: mergeSha,
      baseSha,
      headSha,
      ref: 'refs/pull/42/merge',
      branch: 'feature-x',
      pr: {
        number: 42,
        baseRef: 'main',
        headRef: 'feature-x',
        baseSha,
        headSha,
      },
    }),
    ...overrides,
  };
}

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('manifest schema is versioned and records exact push provenance', () => {
  const manifest = validateCiManifest(createCiManifest(pushInput()));
  assert.equal(manifest.schemaVersion, MANIFEST_SCHEMA_VERSION);
  assert.equal(manifest.repository, EXPECTED_REPOSITORY);
  assert.equal(manifest.workflow.path, CI_WORKFLOW_PATH);
  assert.equal(manifest.workflow.runId, 12345);
  assert.equal(manifest.workflow.runAttempt, 1);
  assert.equal(manifest.source.event, 'push');
  assert.equal(manifest.source.sha, headSha);
  assert.equal(manifest.source.baseSha, baseSha);
  assert.equal(manifest.source.headSha, headSha);
  assert.equal(manifest.source.ref, 'refs/heads/main');
  assert.equal(manifest.source.branch, 'main');
  assert.deepEqual(manifest.affectedProjects, ['blog', 'ts-utils']);
  assert.deepEqual(manifest.deployableProjects, ['blog']);
  assert.equal(manifest.infrastructureChanged, false);
  assert.equal(Object.hasOwn(manifest.source, 'pr'), false);
  assert.equal(MANIFEST_ARTIFACT_NAME, 'ci-affected-manifest');
});

test('manifest includes PR context without secrets and supports valid empty results', () => {
  const manifest = validateCiManifest(
    createCiManifest(
      prInput({
        affectedProjects: [],
        deployableProjects: [],
        infrastructureChanged: true,
      }),
    ),
  );
  assert.deepEqual(manifest.source.pr, {
    number: 42,
    baseRef: 'main',
    headRef: 'feature-x',
    baseSha,
    headSha,
  });
  assert.equal(manifest.source.sha, mergeSha);
  assert.deepEqual(manifest.affectedProjects, []);
  assert.deepEqual(manifest.deployableProjects, []);
  assert.equal(manifest.infrastructureChanged, true);
  assert.doesNotMatch(JSON.stringify(manifest), /token|secret/i);
});

test('manifest validation fails closed on corruption, schema and provenance errors', () => {
  const valid = createCiManifest(pushInput());
  const mutations = [
    { ...valid, schemaVersion: 99 },
    { ...valid, repository: 'evil/repo' },
    { ...valid, workflow: { ...valid.workflow, runAttempt: 0 } },
    { ...valid, source: { ...valid.source, sha: 'deadbeef' } },
    { ...valid, source: { ...valid.source, event: 'workflow_dispatch' } },
    { ...valid, source: { ...valid.source, pr: { number: 42 } } },
    { ...valid, deployableProjects: ['family-quest'] },
    { ...valid, infrastructureChanged: 'false' },
    { ...valid, extraField: 'untrusted' },
  ];
  for (const mutated of mutations) {
    assert.throws(() => validateCiManifest(mutated));
  }

  assert.throws(() => createCiManifest(prInput({ pr: undefined })));
  assert.throws(() =>
    createCiManifest(
      prInput({
        pr: {
          number: 42,
          baseRef: 'main',
          headRef: 'feature-x',
          baseSha,
          headSha: 'a'.repeat(40),
        },
      }),
    ),
  );
  assert.throws(() => createCiManifest(pushInput({ runId: 'abc' })));
  assert.throws(() => createCiManifest(pushInput({ baseSha: '' })));
});

test('affected discovery parsing fails closed on errors and empty output is valid', () => {
  assert.deepEqual(parseNxProjectList(''), []);
  assert.deepEqual(parseNxProjectList('  blog \n\nts-utils\n'), [
    'blog',
    'ts-utils',
  ]);
  assert.deepEqual(parseJsonProjectList('["blog","blog"]'), ['blog']);
  assert.deepEqual(intersectProjects(['blog', 'a'], ['a', 'blog']), [
    'a',
    'blog',
  ]);
  for (const bad of [
    'Error: Nx daemon crashed',
    'blog\nerror: something failed',
    'blog\nblog',
    'blog\n../../etc/passwd',
  ]) {
    assert.throws(() => parseNxProjectList(bad));
  }
  assert.throws(() => parseJsonProjectList('{not json'));
  assert.throws(() => parseJsonProjectList('[1,2]'));
});

test('application registration derives deployable project candidates from Nx app configs', () => {
  const apps = listApplicationProjects(workspaceRoot);
  for (const app of ['bb-score', 'blog', 'bullet-journal', 'family-quest']) {
    assert.ok(apps.includes(app), `Expected deployable app ${app}`);
  }
  assert.equal(apps.includes('md-renderer'), false);
});

test('CLI creates, validates and rejects manifests and discovery inputs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-manifest-'));
  const gitShas = spawnSync('git', ['rev-parse', 'HEAD~1', 'HEAD'], {
    encoding: 'utf8',
  });
  assert.equal(gitShas.status, 0, gitShas.stderr);
  const [cliBase, cliHead] = gitShas.stdout.trim().split(/\s+/);
  try {
    const affectedPath = join(dir, 'affected.txt');
    const e2ePath = join(dir, 'e2e.txt');
    const outputPath = join(dir, 'github-output.txt');
    const manifestPath = join(dir, 'manifest.json');
    writeFileSync(affectedPath, 'blog\nts-utils\n');
    writeFileSync(e2ePath, 'blog\n');
    writeFileSync(outputPath, '');

    const prepare = runCli([
      'prepare',
      '--affected-file',
      affectedPath,
      '--ci-e2e-file',
      e2ePath,
      '--workspace-root',
      workspaceRoot,
      '--base-sha',
      cliBase,
      '--head-sha',
      cliHead,
      '--github-output',
      outputPath,
    ]);
    assert.equal(prepare.status, 0, prepare.stderr);
    const outputs = readFileSync(outputPath, 'utf8');
    assert.match(outputs, /affected_projects=\["blog","ts-utils"\]/);
    assert.match(outputs, /deployable_candidates=\["blog"\]/);
    assert.match(outputs, /ci_e2e_projects=\["blog"\]/);
    assert.match(outputs, /infrastructure_changed=(true|false)/);

    const create = runCli(
      [
        'create',
        '--output',
        manifestPath,
        '--base-sha',
        cliBase,
        '--head-sha',
        cliHead,
        '--branch',
        'main',
        '--affected-projects',
        '["blog","ts-utils"]',
        '--deployable-projects',
        '["blog"]',
        '--infrastructure-changed',
        'false',
      ],
      {
        GITHUB_REPOSITORY: EXPECTED_REPOSITORY,
        GITHUB_RUN_ID: '12345',
        GITHUB_RUN_ATTEMPT: '1',
        GITHUB_EVENT_NAME: 'push',
        GITHUB_SHA: cliHead,
        GITHUB_REF: 'refs/heads/main',
      },
    );
    assert.equal(create.status, 0, create.stderr);
    const validate = runCli(['validate', '--manifest', manifestPath]);
    assert.equal(validate.status, 0, validate.stderr);
    assert.equal(validate.stdout.trim(), 'valid');

    writeFileSync(manifestPath, '{"schemaVersion": 99}');
    assert.equal(runCli(['validate', '--manifest', manifestPath]).status, 1);
    assert.equal(runCli(['unknown']).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
