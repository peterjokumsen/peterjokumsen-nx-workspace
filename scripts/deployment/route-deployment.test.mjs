import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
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
  projectOutputKey,
} from './route-deployment.mjs';
import {
  baseSha,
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
const scriptPath = `${workspaceRoot}/scripts/deployment/route-deployment.mjs`;
const config = loadDeploymentConfig(workspaceRoot);

function runCliAsync(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: workspaceRoot,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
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

test('registry preflight declares explicit allowlisted and required environments', async () => {
  const preflight = preflightEnvironmentRegistry(config);
  assert.equal(preflight.validated, true);
  assert.deepEqual(preflight.requiredEnvironments, [
    'azure-provisioning',
    'azure-what-if',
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

  const environments = [...preflight.requiredEnvironments].map((name) => ({
    name,
    protection_rules:
      name === 'family-quest-production' || name === 'azure-provisioning'
        ? [{ type: 'required_reviewers', reviewers: [{ type: 'User' }] }]
        : [],
    deployment_branch_policy: null,
  }));
  const server = createServer((request, response) => {
    if (
      request.url.startsWith('/repos/') &&
      request.url.includes('/environments')
    ) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ total_count: environments.length, environments }),
      );
      return;
    }
    response.writeHead(404);
    response.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const dir = makeTempDir('route-');
    try {
      const githubOutput = join(dir, 'github-output.txt');
      const parsed = await runCliAsync([
        'preflight',
        '--workspace-root',
        workspaceRoot,
        '--github-api-base',
        `http://127.0.0.1:${port}`,
        '--github-output',
        githubOutput,
      ]);
      assert.equal(parsed.status, 0, parsed.stderr);
      const output = parseGithubOutput(readFileSync(githubOutput, 'utf8'));
      assert.equal(output.validated, 'true');
      assert.deepEqual(JSON.parse(output.authorized_routes), []);
      const body = JSON.parse(parsed.stdout);
      assert.equal(body.environments.length, 12);
    } finally {
      cleanupTempDir(dir);
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('provisioning preflight CLI verifies protected environment and exact main branch policy', async () => {
  const state = {
    protection_rules: [
      { type: 'required_reviewers', reviewers: [{ type: 'User' }] },
    ],
    branchPolicies: [{ name: 'main' }],
  };
  const server = createServer((request, response) => {
    if (request.url.includes('/deployment-branch-policies')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ branch_policies: state.branchPolicies }));
      return;
    }
    if (request.url.includes('/environments')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          total_count: 1,
          environments: [
            {
              name: 'azure-provisioning',
              protection_rules: state.protection_rules,
              deployment_branch_policy: {
                protected_branches: false,
                custom_branch_policies: true,
              },
            },
          ],
        }),
      );
      return;
    }
    response.writeHead(404);
    response.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const args = [
      'preflight-provisioning',
      '--workspace-root',
      workspaceRoot,
      '--github-api-base',
      `http://127.0.0.1:${port}`,
      '--github-token',
      'test-token',
    ];
    const valid = await runCliAsync(args);
    assert.equal(valid.status, 0, valid.stderr);
    const body = JSON.parse(valid.stdout);
    assert.equal(body.validated, true);
    assert.equal(body.environment.name, 'azure-provisioning');
    assert.equal(body.environment.approvalRequired, true);
    assert.deepEqual(body.environment.branchPolicy, {
      customBranchPolicies: true,
      exactMainOnly: true,
    });

    state.branchPolicies = [{ name: '*' }];
    const wildcard = await runCliAsync(args);
    assert.notEqual(wildcard.status, 0);
    assert.match(wildcard.stderr, /must allow only exact 'main'/);

    state.branchPolicies = [{ name: 'main' }];
    state.protection_rules = [];
    const unprotected = await runCliAsync(args);
    assert.notEqual(unprotected.status, 0);
    assert.match(
      unprotected.stderr,
      /must retain required reviewer protection/,
    );
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('registry rejects unknown or arbitrary environment names and missing required mappings', () => {
  const dir = makeTempDir('route-');
  try {
    const configDir = join(dir, '.github', 'deployment');
    mkdirSync(configDir, { recursive: true });
    const invalid = structuredClone(config);
    invalid.applications[0].environments.preview = 'attacker-controlled';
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

test('registry rejects missing, foreign, preview-override and shared SWA resource mappings', () => {
  const dir = makeTempDir('route-');
  try {
    const configDir = join(dir, '.github', 'deployment');
    mkdirSync(configDir, { recursive: true });

    const missing = structuredClone(config);
    delete missing.applications[0].production.resourceName;
    writeFileSync(join(configDir, 'apps.json'), JSON.stringify(missing));
    assert.match(
      runCli(['preflight', '--workspace-root', dir]).stderr,
      /production\.resourceName must be lowercase kebab-case|resourceName\.length|resourceName/,
    );

    const foreign = structuredClone(config);
    foreign.applications[0].production.resourceName = 'bb-score-static-web-app';
    foreign.applications[0].production.resourceGroup = 'bb-score-swa-rg';
    writeFileSync(join(configDir, 'apps.json'), JSON.stringify(foreign));
    assert.match(
      runCli(['preflight', '--workspace-root', dir]).stderr,
      /existing SWA resource 'blog-static-web-app'/,
    );

    const override = structuredClone(config);
    override.applications[0].preview.resourceName =
      'blog-preview-static-web-app';
    writeFileSync(join(configDir, 'apps.json'), JSON.stringify(override));
    assert.match(
      runCli(['preflight', '--workspace-root', dir]).stderr,
      /preview has unexpected field 'resourceName'/,
    );

    const shared = structuredClone(config);
    shared.applications[1].production.resourceName = 'blog-static-web-app';
    shared.applications[1].production.resourceGroup = 'blog-swa-rg';
    writeFileSync(join(configDir, 'apps.json'), JSON.stringify(shared));
    assert.notEqual(runCli(['preflight', '--workspace-root', dir]).status, 0);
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
    assert.equal(Object.hasOwn(result, 'matrix'), false);
    assert.equal(Object.hasOwn(result, 'matrixShared'), false);
    assert.equal(Object.hasOwn(result, 'matrixIsolated'), false);
    assert.equal(Object.hasOwn(result, 'matrixIsolatedDisplay'), false);
    const blog = result.bindingsByOperation.production.blog;
    assert.equal(blog.environmentName, 'blog-production');
    assert.equal(blog.deployEnvironment, 'production');
    assert.equal(blog.swaName, 'blog-static-web-app');
    assert.equal(blog.resourceGroup, 'blog-swa-rg');
    assert.equal(blog.artifactName, 'app-artifact-blog');
    assert.equal(blog.runId, 99);
    assert.equal(blog.headSha, headSha);
    assert.equal(blog.artifactSha, headSha);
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
    assert.equal(fq.swaName, 'family-quest-static-web-app');
    assert.equal(fq.resourceGroup, 'family-quest-swa-rg');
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
    assert.equal(blog.swaName, 'blog-static-web-app');
    assert.equal(blog.resourceGroup, 'blog-swa-rg');
    assert.equal(blog.prNumber, 42);
    assert.equal(blog.concurrencyKey, 'pr-42');
    assert.equal(blog.approvalMode, 'automatic');
    assert.equal(blog.headSha, headSha);
    assert.equal(blog.artifactSha, prManifest({ runId: 77 }).source.sha);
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
        'untrusted PR base ref in manifest',
        prManifest({
          runId: 77,
          pr: {
            number: 42,
            baseRef: 'release',
            headRef: 'feature-branch',
            baseSha,
            headSha,
          },
        }),
        prContext(),
        [],
        openPrState(),
      ],
      [
        'mismatched PR head branch',
        prManifest({ runId: 77 }),
        prContext({
          workflow_run: {
            ...prContext().workflow_run,
            head_branch: 'other-branch',
          },
        }),
        [],
        openPrState(),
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
    assert.equal(blog.swaName, 'blog-static-web-app');
    assert.equal(blog.resourceGroup, 'blog-swa-rg');
    assert.equal(blog.concurrencyKey, 'pr-42');
    assert.equal(blog.approvalMode, 'automatic');
    const fq = first.routes.find(
      (route) => route.key === 'family-quest:cleanup',
    );
    assert.equal(fq.authorized, false);
    assert.match(fq.reason, /cleanup is disabled/);
    assert.equal(first.projectBindings.blog.cleanup.authorized, true);
    assert.equal(
      first.projectBindings.blog.cleanup.environmentName,
      'blog-cleanup',
    );
    assert.equal(first.projectBindings.blog.cleanup.concurrencyKey, 'pr-42');
    assert.equal(first.projectBindings.blog.preview.authorized, false);
    assert.equal(first.projectBindings.blog.production.authorized, false);
    assert.equal(
      first.projectBindings['family-quest'].cleanup.authorized,
      false,
    );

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
          base: {
            ref: 'release',
            repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
          },
        },
      }),
    }).validated,
    false,
  );
  assert.equal(
    createCleanupRoutes({
      config,
      event: closeEvent({
        pull_request: {
          ...closeEvent().pull_request,
          state: 'open',
        },
      }),
    }).validated,
    false,
  );
  assert.equal(
    createCleanupRoutes({
      config,
      event: closeEvent({
        pull_request: {
          ...closeEvent().pull_request,
          merged: 'true',
        },
      }),
    }).validated,
    false,
  );
  assert.equal(
    createCleanupRoutes({
      config,
      event: closeEvent({
        pull_request: {
          ...closeEvent().pull_request,
          base: {
            ...closeEvent().pull_request.base,
            repo: { full_name: 'attacker/fork' },
          },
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

test('PR route bindings preserve both PR head SHA and exact CI artifact SHA', () => {
  const dir = makeTempDir('route-');
  try {
    const manifest = prManifest({ runId: 77 });
    assert.notEqual(manifest.source.sha, manifest.source.headSha);
    writeScenario(dir, manifest, prContext(), openPrState());
    const result = validate(dir);
    const binding = result.bindingsByOperation.preview.blog;
    assert.equal(binding.headSha, manifest.source.headSha);
    assert.equal(binding.artifactSha, manifest.source.sha);
    assert.equal(binding.runId, 77);
    assert.equal(binding.runAttempt, 1);
    assert.equal(result.artifactSha, manifest.source.sha);
    assert.equal(result.headSha, manifest.source.headSha);
    const deniedPreview = result.projectBindings['bb-score'].preview;
    assert.equal(deniedPreview.authorized, false);
    assert.equal(deniedPreview.operation, 'preview');
    assert.match(deniedPreview.reason, /not affected by the originating CI/);
    assert.equal(deniedPreview.infrastructureChanged, false);
    for (const field of [
      'environmentName',
      'deployEnvironment',
      'swaName',
      'resourceGroup',
      'artifactName',
      'runId',
      'runAttempt',
      'headSha',
      'artifactSha',
      'prNumber',
      'concurrencyKey',
      'credentialProfile',
      'approvalMode',
    ]) {
      assert.equal(deniedPreview[field], '', field);
    }
    assert.equal(result.projectBindings.blog.preview.authorized, true);
    assert.equal(
      result.projectBindings.blog.preview.artifactSha,
      manifest.source.sha,
    );

    writeScenario(
      dir,
      manifest,
      {
        workflow_run: {
          ...prContext().workflow_run,
          head_sha: manifest.source.sha,
        },
        repository: prContext().repository,
      },
      openPrState(),
    );
    const refused = validate(dir);
    assert.equal(refused.validated, false);
    assert.match(refused.reason, /head SHA does not match/i);
  } finally {
    cleanupTempDir(dir);
  }
});

test('privileged cleanup rejects fork pull requests and reopened PR state', () => {
  const repository = 'peterjokumsen/peterjokumsen-nx-workspace';
  const fork = closeEvent({
    pull_request: {
      ...closeEvent().pull_request,
      head: { repo: { full_name: 'attacker/fork' } },
    },
  });
  assert.equal(createCleanupRoutes({ config, event: fork }).validated, false);
  assert.match(
    createCleanupRoutes({ config, event: fork }).reason,
    /trusted repository/,
  );

  const missingRepository = closeEvent({
    pull_request: {
      ...closeEvent().pull_request,
      base: { ref: 'main' },
    },
  });
  assert.equal(
    createCleanupRoutes({ config, event: missingRepository }).validated,
    false,
  );

  const validEvent = closeEvent();
  assert.equal(
    createCleanupRoutes({ config, event: validEvent }).validated,
    true,
  );
  const closedLive = {
    number: 42,
    state: 'closed',
    base: { ref: 'main', repo: { full_name: repository } },
    head: { repo: { full_name: repository } },
  };
  assert.equal(
    createCleanupRoutes({
      config,
      event: validEvent,
      livePrState: closedLive,
    }).validated,
    true,
  );
  assert.match(
    createCleanupRoutes({
      config,
      event: validEvent,
      livePrState: { ...closedLive, state: 'open' },
    }).reason,
    /not closed/,
  );
  assert.match(
    createCleanupRoutes({
      config,
      event: validEvent,
      livePrState: { ...closedLive, number: 43 },
    }).reason,
    /number does not match/,
  );
  assert.match(
    createCleanupRoutes({
      config,
      event: validEvent,
      livePrState: {
        ...closedLive,
        head: { repo: { full_name: 'attacker/fork' } },
      },
    }).reason,
    /trusted repository/,
  );
});

test('preview and cleanup bindings share the same per-app per-PR concurrency key', () => {
  const dir = makeTempDir('route-');
  try {
    writeScenario(dir, prManifest({ runId: 77 }), prContext(), openPrState());
    const preview = validate(dir).bindingsByOperation.preview.blog;
    const cleanup = createCleanupRoutes({
      config,
      event: closeEvent(),
    }).bindingsByOperation.cleanup.blog;
    assert.equal(preview.concurrencyKey, 'pr-42');
    assert.equal(cleanup.concurrencyKey, preview.concurrencyKey);

    const otherPr = closeEvent({
      pull_request: { ...closeEvent().pull_request, number: 43 },
    });
    const otherCleanup = createCleanupRoutes({
      config,
      event: otherPr,
    }).bindingsByOperation.cleanup.blog;
    assert.notEqual(otherCleanup.concurrencyKey, cleanup.concurrencyKey);
    assert.equal(otherCleanup.concurrencyKey, 'pr-43');
    assert.equal(otherCleanup.deployEnvironment, '43');
    assert.equal(otherCleanup.swaName, cleanup.swaName);
    assert.equal(otherCleanup.resourceGroup, cleanup.resourceGroup);
  } finally {
    cleanupTempDir(dir);
  }
});

test('preview, cleanup and production bindings target the same existing SWA with distinct environments', () => {
  const dir = makeTempDir('route-');
  try {
    writeScenario(dir, prManifest({ runId: 77 }), prContext(), openPrState());
    const previewOutput = join(dir, 'preview-output.txt');
    const previewRun = runCli([
      'route',
      '--manifest',
      join(dir, 'manifest.json'),
      '--context-file',
      join(dir, 'context.json'),
      '--pr-state-file',
      join(dir, 'pr.json'),
      '--workspace-root',
      workspaceRoot,
      '--github-output',
      previewOutput,
    ]);
    assert.equal(previewRun.status, 0, previewRun.stderr);
    const preview = JSON.parse(
      parseGithubOutput(readFileSync(previewOutput, 'utf8')).project_blog,
    ).preview;
    assert.equal(preview.authorized, true);
    assert.equal(preview.deployEnvironment, '42');
    assert.equal(preview.swaName, 'blog-static-web-app');
    assert.equal(preview.resourceGroup, 'blog-swa-rg');

    writeScenario(dir, pushManifest(), pushContext());
    const productionOutput = join(dir, 'production-output.txt');
    const productionRun = runCli([
      'route',
      '--manifest',
      join(dir, 'manifest.json'),
      '--context-file',
      join(dir, 'context.json'),
      '--current-main-sha',
      headSha,
      '--workspace-root',
      workspaceRoot,
      '--github-output',
      productionOutput,
    ]);
    assert.equal(productionRun.status, 0, productionRun.stderr);
    const production = JSON.parse(
      parseGithubOutput(readFileSync(productionOutput, 'utf8')).project_blog,
    ).production;
    assert.equal(production.authorized, true);
    assert.equal(production.deployEnvironment, 'production');
    assert.equal(production.swaName, preview.swaName);
    assert.equal(production.resourceGroup, preview.resourceGroup);

    writeScenario(dir, closeEvent(), closeEvent());
    const cleanupOutput = join(dir, 'cleanup-output.txt');
    const cleanupRun = runCli([
      'cleanup',
      '--context-file',
      join(dir, 'context.json'),
      '--workspace-root',
      workspaceRoot,
      '--github-output',
      cleanupOutput,
    ]);
    assert.equal(cleanupRun.status, 0, cleanupRun.stderr);
    const cleanup = JSON.parse(
      parseGithubOutput(readFileSync(cleanupOutput, 'utf8')).project_blog,
    ).cleanup;
    assert.equal(cleanup.authorized, true);
    assert.equal(cleanup.deployEnvironment, '42');
    assert.equal(cleanup.swaName, preview.swaName);
    assert.equal(cleanup.resourceGroup, preview.resourceGroup);

    assert.notEqual(preview.environmentName, production.environmentName);
    assert.notEqual(cleanup.environmentName, production.environmentName);
    assert.notEqual(preview.environmentName, cleanup.environmentName);

    const skipped = JSON.parse(
      parseGithubOutput(readFileSync(previewOutput, 'utf8')).project_bb_score,
    ).preview;
    assert.equal(skipped.authorized, false);
    assert.equal(skipped.environmentName, '');
    assert.equal(skipped.deployEnvironment, '');
    assert.equal(skipped.swaName, '');
    assert.equal(skipped.resourceGroup, '');
    const otherApp = createCleanupRoutes({
      config,
      event: closeEvent(),
    }).bindingsByOperation.cleanup['bb-score'];
    assert.notEqual(otherApp.swaName, cleanup.swaName);
    assert.notEqual(otherApp.resourceGroup, cleanup.resourceGroup);
  } finally {
    cleanupTempDir(dir);
  }
});

test('project binding outputs preserve PR head and exact artifact SHA provenance', () => {
  const dir = makeTempDir('route-');
  try {
    const githubOutput = join(dir, 'github-output.txt');
    const manifest = prManifest({ runId: 77 });
    writeScenario(dir, manifest, prContext(), openPrState());
    const parsed = runCli([
      'route',
      '--manifest',
      join(dir, 'manifest.json'),
      '--context-file',
      join(dir, 'context.json'),
      '--pr-state-file',
      join(dir, 'pr.json'),
      '--workspace-root',
      workspaceRoot,
      '--github-output',
      githubOutput,
    ]);
    assert.equal(parsed.status, 0, parsed.stderr);
    const output = parseGithubOutput(readFileSync(githubOutput, 'utf8'));
    assert.equal(output.head_sha, manifest.source.headSha);
    assert.equal(output.artifact_sha, manifest.source.sha);
    assert.equal(output.sha, manifest.source.sha);
    assert.notEqual(output.head_sha, output.artifact_sha);
    const projectKeys = Object.keys(output).filter((key) =>
      key.startsWith('project_'),
    );
    assert.deepEqual(projectKeys.sort(), [
      'project_bb_score',
      'project_blog',
      'project_bullet_journal',
      'project_family_quest',
    ]);
    assert.equal(projectOutputKey('bb-score'), 'project_bb_score');
    const blog = JSON.parse(output.project_blog);
    assert.equal(blog.preview.authorized, true);
    assert.equal(blog.preview.environmentName, 'blog-preview');
    assert.equal(blog.preview.artifactSha, manifest.source.sha);
    assert.equal(blog.preview.headSha, manifest.source.headSha);
    assert.equal(blog.production.authorized, false);
    assert.equal(blog.production.environmentName, '');
    assert.equal(blog.cleanup.authorized, false);
    assert.equal(blog.cleanup.environmentName, '');
    const familyQuest = JSON.parse(output.project_family_quest);
    assert.equal(familyQuest.preview.authorized, false);
    assert.equal(familyQuest.preview.environmentName, '');
    assert.equal(familyQuest.production.authorized, false);
    assert.equal(familyQuest.production.environmentName, '');
    assert.equal(familyQuest.cleanup.authorized, false);
  } finally {
    cleanupTempDir(dir);
  }
});
