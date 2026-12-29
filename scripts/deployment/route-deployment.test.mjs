import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseGithubOutput } from '../ci/github-output.mjs';
import {
  cleanupTempDir,
  makeTempDir,
  runNodeCli,
} from '../ci/test-helpers.mjs';
import { loadDeploymentConfig } from './config.mjs';
import {
  createCleanupRoutes,
  createDeploymentRoutes,
  preflightEnvironmentRegistry,
} from './route-deployment.mjs';
import {
  headSha,
  prManifest,
  pushContext,
  pushManifest,
  writeScenario,
} from './test-fixtures.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const scriptPath = `${workspaceRoot}/scripts/deployment/route-deployment.mjs`;
const config = loadDeploymentConfig(workspaceRoot);

function prContext(overrides = {}) {
  return {
    workflow_run: {
      id: 77,
      run_attempt: 1,
      conclusion: 'success',
      event: 'pull_request',
      head_sha: headSha,
      head_branch: 'feature-branch',
      pull_requests: [{ number: 42 }],
      head_repository: {
        full_name: 'peterjokumsen/peterjokumsen-nx-workspace',
      },
    },
    repository: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
    ...overrides,
  };
}

function openPrState(overrides = {}) {
  return {
    number: 42,
    state: 'OPEN',
    base: { ref: 'main' },
    head: { sha: headSha },
    ...overrides,
  };
}

function closeEvent(overrides = {}) {
  return {
    action: 'closed',
    repository: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
    pull_request: {
      number: 42,
      state: 'closed',
      merged: false,
      base: { ref: 'main' },
    },
    ...overrides,
  };
}

function runCli(args) {
  return runNodeCli(scriptPath, args);
}

function validate(dir, mode = 'route', extraArgs = []) {
  const args = [
    mode,
    '--context-file',
    join(dir, 'context.json'),
    '--workspace-root',
    workspaceRoot,
    ...extraArgs,
  ];
  if (mode === 'route') {
    args.push('--manifest', join(dir, 'manifest.json'));
  }
  if (existsSync(join(dir, 'pr.json'))) {
    args.push('--pr-state-file', join(dir, 'pr.json'));
  }
  return JSON.parse(runCli(args).stdout);
}

test('registry preflight declares explicit allowlisted and required environments', () => {
  const preflight = preflightEnvironmentRegistry(config);
  assert.equal(preflight.validated, true);
  assert.deepEqual(preflight.requiredEnvironments, [
    'bb-score-cleanup',
    'bb-score-preview',
    'bb-score-production',
    'blog-cleanup',
    'blog-preview',
    'blog-production',
    'bullet-journal-cleanup',
    'bullet-journal-preview',
    'bullet-journal-production',
    'family-quest-production',
  ]);
  assert.deepEqual(preflight.reservedEnvironments, [
    'bb-score-staging',
    'blog-staging',
    'bullet-journal-staging',
  ]);
  const familyQuest = preflight.bindings.find(
    (binding) => binding.app === 'family-quest',
  );
  assert.deepEqual(familyQuest.environments, {
    production: 'family-quest-production',
  });
  assert.match(
    familyQuest.federatedSubjectPrefix,
    /^repo:peterjokumsen\/peterjokumsen-nx-workspace:environment:$/,
  );

  const dir = makeTempDir('route-');
  try {
    const githubOutput = join(dir, 'github-output.txt');
    const parsed = runCli([
      'preflight',
      '--workspace-root',
      workspaceRoot,
      '--github-output',
      githubOutput,
    ]);
    assert.equal(parsed.status, 0, parsed.stderr);
    const output = parseGithubOutput(readFileSync(githubOutput, 'utf8'));
    assert.equal(output.validated, 'true');
    assert.deepEqual(JSON.parse(output.authorized_routes), []);
  } finally {
    cleanupTempDir(dir);
  }
});

test('registry rejects unknown or arbitrary environment names and missing required mappings', () => {
  const dir = makeTempDir('route-');
  try {
    const invalid = structuredClone(config);
    invalid.applications[0].environments.preview = 'attacker-controlled';
    writeFileSync(join(dir, 'apps.json'), JSON.stringify(invalid));
    const configDir = join(dir, '.github', 'deployment');
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, 'apps.json'), JSON.stringify(invalid));
    const result = runCli(['preflight', '--workspace-root', dir]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /exact allowlisted/);

    const missing = structuredClone(config);
    delete missing.applications[0].environments.preview;
    writeFileSync(join(configDir, 'apps.json'), JSON.stringify(missing));
    const missingResult = runCli(['preflight', '--workspace-root', dir]);
    assert.notEqual(missingResult.status, 0);
    assert.match(missingResult.stderr, /is required for enabled preview/);
  } finally {
    cleanupTempDir(dir);
  }
});

test('push routes authorize only affected shared production apps with exact bindings', () => {
  const dir = makeTempDir('route-');
  try {
    writeScenario(dir, pushManifest(), pushContext());
    const result = validate(dir, 'route', ['--current-main-sha', headSha]);
    assert.equal(result.validated, true);
    assert.equal(result.eligible, true);
    assert.deepEqual(result.authorizedRoutes, ['blog:production']);
    assert.deepEqual(
      result.matrixShared.map((item) => item.app),
      ['blog'],
    );
    assert.deepEqual(result.matrixIsolated, []);
    const blog = result.bindingsByOperation.production.blog;
    assert.equal(blog.environmentName, 'blog-production');
    assert.equal(blog.deployEnvironment, 'production');
    assert.equal(blog.artifactName, 'app-artifact-blog');
    assert.equal(blog.runId, 99);
    assert.equal(blog.sha, headSha);
    assert.equal(blog.concurrencyKey, 'production');
    assert.equal(blog.approvalMode, 'protected');
    assert.deepEqual(result.bindingsByOperation.preview, {});
    assert.deepEqual(result.bindingsByOperation.cleanup, {});
    assert.equal(result.routes.length, 16);
    const fqProduction = result.routes.find(
      (route) => route.key === 'family-quest:production',
    );
    assert.equal(fqProduction.authorized, false);
    assert.equal(fqProduction.environmentName, undefined);
    assert.match(fqProduction.reason, /not affected by the originating CI run/);
  } finally {
    cleanupTempDir(dir);
  }
});

test('Family Quest production stays fail-closed unless explicit authorization is supplied', () => {
  const dir = makeTempDir('route-');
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
    const denied = validate(dir, 'route', ['--current-main-sha', headSha]);
    assert.deepEqual(denied.authorizedRoutes, ['blog:production']);
    const deniedFq = denied.routes.find(
      (route) => route.key === 'family-quest:production',
    );
    assert.equal(deniedFq.authorized, false);
    assert.equal(deniedFq.environmentName, undefined);
    assert.match(deniedFq.reason, /FAMILY_QUEST_DEPLOYMENT_AUTHORIZED/);

    const authorized = validate(dir, 'route', [
      '--current-main-sha',
      headSha,
      '--authorization',
      JSON.stringify({ FAMILY_QUEST_DEPLOYMENT_AUTHORIZED: 'true' }),
    ]);
    assert.deepEqual(authorized.authorizedRoutes, [
      'blog:production',
      'family-quest:production',
    ]);
    const fq = authorized.bindingsByOperation.production['family-quest'];
    assert.equal(fq.environmentName, 'family-quest-production');
    assert.equal(fq.credentialProfile, 'isolated');
    assert.equal(fq.infrastructureChanged, true);
  } finally {
    cleanupTempDir(dir);
  }
});

test('open PR routes authorize only enabled previews and never production or cleanup', () => {
  const dir = makeTempDir('route-');
  try {
    writeScenario(dir, prManifest({ runId: 77 }), prContext(), openPrState());
    const result = validate(dir);
    assert.equal(result.validated, true);
    assert.equal(result.event, 'pull_request');
    assert.deepEqual(result.authorizedRoutes, ['blog:preview']);
    const blog = result.bindingsByOperation.preview.blog;
    assert.equal(blog.environmentName, 'blog-preview');
    assert.equal(blog.deployEnvironment, '42');
    assert.equal(blog.prNumber, 42);
    assert.equal(blog.concurrencyKey, 'pr-42');
    assert.equal(blog.approvalMode, 'automatic');
    assert.equal(blog.sha, headSha);
    assert.equal(blog.manifestSha, prManifest({ runId: 77 }).source.sha);
    const fqPreview = result.routes.find(
      (route) => route.key === 'family-quest:preview',
    );
    assert.equal(fqPreview.authorized, false);
    assert.match(fqPreview.reason, /previews are disabled/);
    assert.deepEqual(result.bindingsByOperation.production, {});
    assert.deepEqual(result.bindingsByOperation.cleanup, {});
  } finally {
    cleanupTempDir(dir);
  }
});

test('valid empty and unaffected manifests skip all routes without failing closed', () => {
  const dir = makeTempDir('route-');
  try {
    writeScenario(
      dir,
      pushManifest({ affectedProjects: [], deployableProjects: [] }),
      pushContext(),
    );
    const empty = validate(dir, 'route', ['--current-main-sha', headSha]);
    assert.equal(empty.validated, true);
    assert.equal(empty.eligible, false);
    assert.deepEqual(empty.authorizedRoutes, []);
    assert.equal(empty.summary.authorized, 0);
    assert.equal(empty.routes.length, 16);
    assert.match(empty.reason, /No authorized/);

    writeScenario(
      dir,
      pushManifest({
        affectedProjects: ['ts-utils'],
        deployableProjects: [],
      }),
      pushContext(),
    );
    const unaffected = validate(dir, 'route', ['--current-main-sha', headSha]);
    assert.equal(unaffected.validated, true);
    assert.equal(unaffected.eligible, false);
    assert.deepEqual(unaffected.authorizedRoutes, []);
  } finally {
    cleanupTempDir(dir);
  }
});

test('stale, failed, replayed and untrusted CI contexts fail closed', () => {
  const dir = makeTempDir('route-');
  try {
    const cases = [
      [
        'failed CI',
        pushManifest(),
        pushContext({
          workflow_run: {
            ...pushContext().workflow_run,
            conclusion: 'failure',
          },
        }),
        ['--current-main-sha', headSha],
      ],
      [
        'cancelled CI',
        pushManifest(),
        pushContext({
          workflow_run: {
            ...pushContext().workflow_run,
            conclusion: 'cancelled',
          },
        }),
        ['--current-main-sha', headSha],
      ],
      [
        'superseded main',
        pushManifest(),
        pushContext(),
        ['--current-main-sha', 'f'.repeat(40)],
      ],
      [
        'wrong run id',
        pushManifest(),
        pushContext({
          workflow_run: {
            ...pushContext().workflow_run,
            id: 100,
          },
        }),
        ['--current-main-sha', headSha],
      ],
      [
        'wrong run attempt',
        pushManifest(),
        pushContext({
          workflow_run: {
            ...pushContext().workflow_run,
            run_attempt: 2,
          },
        }),
        ['--current-main-sha', headSha],
      ],
      [
        'wrong head SHA',
        pushManifest(),
        pushContext({
          workflow_run: {
            ...pushContext().workflow_run,
            head_sha: 'a'.repeat(40),
          },
        }),
        ['--current-main-sha', headSha],
      ],
      [
        'untrusted head repository',
        pushManifest(),
        pushContext({
          workflow_run: {
            ...pushContext().workflow_run,
            head_repository: { full_name: 'fork/attacker' },
          },
        }),
        ['--current-main-sha', headSha],
      ],
      [
        'untrusted repository',
        pushManifest(),
        pushContext({
          repository: { full_name: 'fork/attacker' },
        }),
        ['--current-main-sha', headSha],
      ],
      [
        'wrong branch',
        pushManifest(),
        pushContext({
          workflow_run: {
            ...pushContext().workflow_run,
            head_branch: 'feature',
          },
        }),
        ['--current-main-sha', headSha],
      ],
      [
        'stale PR head',
        prManifest({ runId: 77 }),
        prContext(),
        [],
        openPrState({ head: { sha: 'a'.repeat(40) } }),
      ],
      [
        'closed PR',
        prManifest({ runId: 77 }),
        prContext(),
        [],
        openPrState({ state: 'CLOSED' }),
      ],
      [
        'non-main PR base',
        prManifest({ runId: 77 }),
        prContext(),
        [],
        openPrState({ base: { ref: 'release' } }),
      ],
    ];
    for (const [label, manifest, context, args, prState] of cases) {
      writeScenario(dir, manifest, context, prState);
      const result = validate(dir, 'route', args);
      assert.equal(result.validated, false, `Expected fail-closed: ${label}`);
      assert.equal(result.eligible, false, `Expected no route: ${label}`);
      assert.deepEqual(result.authorizedRoutes, [], label);
      assert.deepEqual(result.routes, [], label);
    }
  } finally {
    cleanupTempDir(dir);
  }
});

test('missing or malformed manifest fails closed and distinguishes empty success', () => {
  const dir = makeTempDir('route-');
  try {
    writeScenario(dir, pushManifest(), pushContext());
    const missing = runCli([
      'route',
      '--manifest',
      join(dir, 'missing.json'),
      '--context-file',
      join(dir, 'context.json'),
      '--workspace-root',
      workspaceRoot,
    ]);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /ENOENT/);

    writeFileSync(join(dir, 'manifest.json'), '{not-json');
    const malformed = runCli([
      'route',
      '--manifest',
      join(dir, 'manifest.json'),
      '--context-file',
      join(dir, 'context.json'),
      '--workspace-root',
      workspaceRoot,
    ]);
    assert.notEqual(malformed.status, 0);
    assert.match(malformed.stderr, /JSON/);
  } finally {
    cleanupTempDir(dir);
  }
});

test('cleanup routes are independent of CI, registry-driven and idempotent', () => {
  const dir = makeTempDir('route-');
  try {
    writeScenario(dir, closeEvent(), closeEvent());
    const first = validate(dir, 'cleanup');
    const second = validate(dir, 'cleanup');
    assert.equal(first.validated, true);
    assert.equal(second.validated, true);
    assert.deepEqual(first.authorizedRoutes, second.authorizedRoutes);
    assert.deepEqual(first.authorizedRoutes, [
      'blog:cleanup',
      'bb-score:cleanup',
      'bullet-journal:cleanup',
    ]);
    const blog = first.bindingsByOperation.cleanup.blog;
    assert.equal(blog.environmentName, 'blog-cleanup');
    assert.equal(blog.deployEnvironment, '42');
    assert.equal(blog.concurrencyKey, 'pr-42');
    assert.equal(blog.approvalMode, 'automatic');
    const fq = first.routes.find(
      (route) => route.key === 'family-quest:cleanup',
    );
    assert.equal(fq.authorized, false);
    assert.match(fq.reason, /cleanup is disabled/);

    writeScenario(
      dir,
      closeEvent({
        pull_request: { ...closeEvent().pull_request, merged: true },
      }),
      closeEvent(),
    );
    const merged = validate(dir, 'cleanup');
    assert.deepEqual(merged.authorizedRoutes, first.authorizedRoutes);

    const githubOutput = join(dir, 'cleanup-output.txt');
    const cli = runCli([
      'cleanup',
      '--context-file',
      join(dir, 'context.json'),
      '--workspace-root',
      workspaceRoot,
      '--github-output',
      githubOutput,
    ]);
    assert.equal(cli.status, 0, cli.stderr);
    const output = parseGithubOutput(readFileSync(githubOutput, 'utf8'));
    assert.equal(output.validated, 'true');
    assert.equal(output.event, 'pull_request_closed');
    assert.equal(
      JSON.parse(output.bindings_cleanup).blog.environmentName,
      'blog-cleanup',
    );
  } finally {
    cleanupTempDir(dir);
  }
});

test('invalid close events fail closed without cleanup authorization', () => {
  assert.equal(
    createCleanupRoutes({ config, event: closeEvent({ action: 'opened' }) })
      .validated,
    false,
  );
  assert.equal(
    createCleanupRoutes({
      config,
      event: closeEvent({
        pull_request: {
          ...closeEvent().pull_request,
          base: { ref: 'release' },
        },
      }),
    }).validated,
    false,
  );
  assert.equal(
    createCleanupRoutes({
      config,
      event: closeEvent({
        pull_request: { ...closeEvent().pull_request, number: 0 },
      }),
    }).validated,
    false,
  );
  assert.equal(
    createCleanupRoutes({
      config,
      event: closeEvent({
        repository: { full_name: 'fork/attacker' },
      }),
    }).validated,
    false,
  );
});

test('routing contract requires exact CI context and never trusts close events for deployment', () => {
  assert.equal(
    createDeploymentRoutes({
      config,
      manifest: pushManifest(),
      context: closeEvent(),
      currentMainSha: headSha,
    }).validated,
    false,
  );
});
