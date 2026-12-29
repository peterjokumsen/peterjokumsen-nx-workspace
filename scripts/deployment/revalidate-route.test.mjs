import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { cleanupTempDir, makeTempDir } from '../ci/test-helpers.mjs';
import { loadDeploymentConfig } from './config.mjs';
import { revalidateProjectRoute } from './revalidate-route.mjs';
import {
  createCleanupRoutes,
  createDeploymentRoutes,
} from './route-deployment.mjs';
import {
  headSha,
  openPrState,
  prContext,
  prManifest,
  pushContext,
  pushManifest,
} from './test-fixtures.mjs';

const config = loadDeploymentConfig();

function closeEvent(overrides = {}) {
  const repository = 'peterjokumsen/peterjokumsen-nx-workspace';
  return {
    action: 'closed',
    repository: { full_name: repository },
    pull_request: {
      number: 42,
      state: 'closed',
      merged: true,
      base: { ref: 'main', repo: { full_name: repository } },
      head: { repo: { full_name: repository } },
    },
    ...overrides,
  };
}

function closedLiveState(overrides = {}) {
  const repository = 'peterjokumsen/peterjokumsen-nx-workspace';
  return {
    number: 42,
    state: 'closed',
    base: { ref: 'main', repo: { full_name: repository } },
    head: { repo: { full_name: repository } },
    ...overrides,
  };
}

test('revalidation accepts a still-authorized exact production route', () => {
  const routes = createDeploymentRoutes({
    config,
    manifest: pushManifest(),
    context: pushContext(),
    currentMainSha: headSha,
  });
  const binding = routes.projectBindings.blog.production;
  assert.equal(binding.authorized, true);
  const result = revalidateProjectRoute({
    config,
    mode: 'route',
    context: pushContext(),
    manifest: pushManifest(),
    options: {
      app: 'blog',
      operation: 'production',
      binding,
      currentMainSha: headSha,
    },
  });
  assert.equal(result.validated, true);
  assert.equal(result.key, 'blog:production');
  assert.equal(result.environmentName, 'blog-production');
  assert.equal(result.credentialProfile, 'shared');
});

test('revalidation rejects tampered bindings, stale SHA, superseded main and gated routes', () => {
  const manifest = pushManifest({
    affectedProjects: ['blog', 'family-quest'],
    deployableProjects: ['blog', 'family-quest'],
  });
  const routes = createDeploymentRoutes({
    config,
    manifest,
    context: pushContext(),
    currentMainSha: headSha,
  });
  const production = routes.projectBindings.blog.production;
  const baseOptions = {
    app: 'blog',
    operation: 'production',
    binding: production,
    currentMainSha: headSha,
  };
  const assertFails = (
    options,
    pattern = /stale|no longer authorized|not authorized|not the allowlisted|not the registered|must target|superseded|not registered|required/,
  ) =>
    assert.throws(
      () =>
        revalidateProjectRoute({
          config,
          mode: 'route',
          context: pushContext(),
          manifest,
          options,
        }),
      pattern,
    );

  assertFails({
    ...baseOptions,
    binding: { ...production, artifactSha: 'a'.repeat(40) },
  });
  assertFails({
    ...baseOptions,
    binding: { ...production, headSha: 'a'.repeat(40) },
  });
  assertFails({
    ...baseOptions,
    binding: { ...production, environmentName: 'production' },
  });
  assertFails({
    ...baseOptions,
    binding: { ...production, deployEnvironment: 'staging' },
  });
  assertFails({
    ...baseOptions,
    binding: { ...production, swaName: 'other-static-web-app' },
  });
  assertFails({
    ...baseOptions,
    binding: { ...production, resourceGroup: 'other-swa-rg' },
  });
  assertFails({
    ...baseOptions,
    binding: { ...production, artifactName: 'app-artifact-other' },
  });
  assertFails({
    ...baseOptions,
    binding: { ...production, runAttempt: 2 },
  });
  assertFails({
    ...baseOptions,
    binding: { ...production, authorized: false },
  });
  assertFails({
    ...baseOptions,
    binding: { ...production, credentialProfile: 'isolated' },
  });
  assertFails(
    {
      ...baseOptions,
      currentMainSha: 'f'.repeat(40),
    },
    /Route revalidation failed: Originating CI commit is superseded/,
  );
  assertFails({
    ...baseOptions,
    app: 'family-quest',
    operation: 'production',
    binding: routes.projectBindings['family-quest'].production,
  });
  assertFails(
    {
      ...baseOptions,
      app: 'unknown',
    },
    /is not registered/,
  );
  assertFails({
    ...baseOptions,
    binding: '{}',
  });
  assertFails({
    ...baseOptions,
    binding: undefined,
  });
});

test('revalidation keeps PR head SHA distinct from the exact CI artifact SHA', () => {
  const dir = makeTempDir('reval-');
  try {
    const prStateFile = join(dir, 'pr.json');
    writeFileSync(prStateFile, `${JSON.stringify(openPrState())}\n`);
    const manifest = prManifest({ runId: 77 });
    const routes = createDeploymentRoutes({
      config,
      manifest,
      context: prContext(),
      prStateFile,
    });
    const binding = routes.projectBindings.blog.preview;
    assert.equal(binding.headSha, manifest.source.headSha);
    assert.equal(binding.artifactSha, manifest.source.sha);
    const options = {
      app: 'blog',
      operation: 'preview',
      binding,
      prStateFile,
    };
    const input = {
      config,
      mode: 'route',
      context: prContext(),
      manifest,
    };
    assert.equal(revalidateProjectRoute({ ...input, options }).validated, true);
    assert.throws(
      () =>
        revalidateProjectRoute({
          ...input,
          options: {
            ...options,
            binding: { ...binding, artifactSha: headSha },
          },
        }),
      /artifactSha is stale/,
    );
    assert.throws(
      () =>
        revalidateProjectRoute({
          ...input,
          options: {
            ...options,
            binding: { ...binding, headSha: manifest.source.sha },
          },
        }),
      /headSha is stale/,
    );
    assert.throws(
      () =>
        revalidateProjectRoute({
          ...input,
          options: {
            ...options,
            binding: { ...binding, deployEnvironment: '43' },
          },
        }),
      /must target the exact pull request preview environment '42'/,
    );
    assert.throws(
      () =>
        revalidateProjectRoute({
          ...input,
          options: {
            ...options,
            binding: { ...binding, deployEnvironment: 'production' },
          },
        }),
      /must target the exact pull request preview environment '42'/,
    );
    assert.throws(
      () =>
        revalidateProjectRoute({
          ...input,
          options: {
            ...options,
            binding: { ...binding, swaName: 'other-static-web-app' },
          },
        }),
      /not the registered/,
    );
    assert.throws(
      () =>
        revalidateProjectRoute({
          ...input,
          context: prContext({
            workflow_run: {
              ...prContext().workflow_run,
              conclusion: 'failure',
            },
          }),
          options,
        }),
      /Route revalidation failed/,
    );
    writeFileSync(
      prStateFile,
      `${JSON.stringify(openPrState({ state: 'CLOSED' }))}\n`,
    );
    assert.throws(
      () => revalidateProjectRoute({ ...input, options }),
      /Route revalidation failed: Pull request is not open/,
    );
  } finally {
    cleanupTempDir(dir);
  }
});

test('cleanup revalidation requires trusted closed state and rejects disabled projects', () => {
  const cleanupRoutes = createCleanupRoutes({ config, event: closeEvent() });
  const binding = cleanupRoutes.projectBindings['bb-score'].cleanup;
  assert.equal(binding.authorized, true);
  const options = {
    app: 'bb-score',
    operation: 'cleanup',
    binding,
  };
  const result = revalidateProjectRoute({
    config,
    mode: 'cleanup',
    context: closeEvent(),
    livePrState: closedLiveState(),
    options,
  });
  assert.equal(result.validated, true);
  assert.equal(result.concurrencyKey, 'pr-42');
  assert.equal(result.environmentName, 'bb-score-cleanup');

  assert.throws(
    () =>
      revalidateProjectRoute({
        config,
        mode: 'cleanup',
        context: closeEvent(),
        livePrState: closedLiveState({ state: 'open' }),
        options,
      }),
    /Route revalidation failed: Pull request is not closed/,
  );
  assert.throws(
    () =>
      revalidateProjectRoute({
        config,
        mode: 'cleanup',
        context: closeEvent(),
        livePrState: closedLiveState({
          base: {
            ref: 'release',
            repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
          },
        }),
        options,
      }),
    /Route revalidation failed: Pull request does not target main/,
  );
  assert.throws(
    () =>
      revalidateProjectRoute({
        config,
        mode: 'cleanup',
        context: closeEvent(),
        livePrState: closedLiveState({
          base: { ref: 'main', repo: { full_name: 'attacker/fork' } },
        }),
        options,
      }),
    /Route revalidation failed: Live pull request repositories are not the trusted repository/,
  );
  assert.throws(
    () =>
      revalidateProjectRoute({
        config,
        mode: 'cleanup',
        context: closeEvent(),
        livePrState: null,
        options,
      }),
    /Live pull request state is required/,
  );
  assert.throws(
    () =>
      revalidateProjectRoute({
        config,
        mode: 'cleanup',
        context: closeEvent(),
        livePrState: closedLiveState(),
        options: {
          ...options,
          app: 'family-quest',
          binding: cleanupRoutes.projectBindings['family-quest'].cleanup,
        },
      }),
    /not authorized/,
  );
  assert.throws(
    () =>
      revalidateProjectRoute({
        config,
        mode: 'cleanup',
        context: closeEvent({ action: 'opened' }),
        livePrState: closedLiveState(),
        options,
      }),
    /Route revalidation failed/,
  );
  assert.throws(
    () =>
      revalidateProjectRoute({
        config,
        mode: 'cleanup',
        context: closeEvent(),
        livePrState: closedLiveState(),
        options: {
          ...options,
          binding: { ...binding, concurrencyKey: 'pr-43' },
        },
      }),
    /concurrencyKey is stale/,
  );
  assert.throws(
    () =>
      revalidateProjectRoute({
        config,
        mode: 'cleanup',
        context: closeEvent(),
        livePrState: closedLiveState(),
        options: {
          ...options,
          binding: { ...binding, deployEnvironment: 'production' },
        },
      }),
    /must target the exact pull request preview environment '42'/,
  );
  assert.throws(
    () =>
      revalidateProjectRoute({
        config,
        mode: 'cleanup',
        context: closeEvent(),
        livePrState: closedLiveState(),
        options: {
          ...options,
          binding: { ...binding, swaName: 'blog-static-web-app' },
        },
      }),
    /not the registered 'bb-score-static-web-app'/,
  );
});
