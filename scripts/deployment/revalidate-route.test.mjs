import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { cleanupTempDir, makeTempDir } from '../ci/test-helpers.mjs';
import { loadDeploymentConfig } from './config.mjs';
import { revalidateProjectRoute } from './revalidate-route.mjs';
import {
  headSha,
  prManifest,
  pushContext,
  pushManifest,
} from './test-fixtures.mjs';

const config = loadDeploymentConfig();

function prContext() {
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
      merged: true,
      base: { ref: 'main' },
    },
    ...overrides,
  };
}

function baseOptions(overrides = {}) {
  return {
    app: 'blog',
    operation: 'production',
    environmentName: 'blog-production',
    deployEnvironment: 'production',
    sha: headSha,
    ...overrides,
  };
}

test('revalidation accepts a still-authorized exact production route', () => {
  const result = revalidateProjectRoute({
    config,
    mode: 'route',
    context: pushContext(),
    manifest: pushManifest(),
    options: baseOptions({ currentMainSha: headSha }),
  });
  assert.equal(result.validated, true);
  assert.equal(result.key, 'blog:production');
  assert.equal(result.environmentName, 'blog-production');
  assert.equal(result.credentialProfile, 'shared');
});

test('revalidation rejects stale SHA, superseded main, wrong environment and gated routes', () => {
  const assertFails = (input) =>
    assert.throws(
      () =>
        revalidateProjectRoute({
          config,
          mode: 'route',
          context: pushContext(),
          manifest: pushManifest({
            affectedProjects: ['blog', 'family-quest'],
            deployableProjects: ['blog', 'family-quest'],
          }),
          ...input,
        }),
      /stale|not the allowlisted|no longer authorized|superseded/,
    );

  assertFails({
    options: baseOptions({
      sha: 'a'.repeat(40),
      currentMainSha: headSha,
    }),
  });
  assertFails({
    options: baseOptions({
      currentMainSha: 'f'.repeat(40),
    }),
  });
  assertFails({
    options: baseOptions({
      environmentName: 'production',
      currentMainSha: headSha,
    }),
  });
  assertFails({
    options: baseOptions({
      app: 'family-quest',
      operation: 'production',
      environmentName: 'family-quest-production',
      currentMainSha: headSha,
    }),
  });
  assertFails({
    options: baseOptions({
      app: 'unknown',
      currentMainSha: headSha,
    }),
  });
});

test('revalidation accepts open PR previews and rejects closed or stale PRs', () => {
  const dir = makeTempDir('reval-');
  try {
    const prStateFile = join(dir, 'pr.json');
    writeFileSync(prStateFile, `${JSON.stringify(openPrState())}\n`);
    const options = {
      app: 'blog',
      operation: 'preview',
      environmentName: 'blog-preview',
      deployEnvironment: '42',
      sha: headSha,
      prNumber: '42',
      prStateFile,
    };
    const input = {
      mode: 'route',
      context: prContext(),
      manifest: prManifest({ runId: 77 }),
      options,
    };
    assert.equal(revalidateProjectRoute({ config, ...input }).validated, true);
    assert.throws(
      () =>
        revalidateProjectRoute({
          config,
          ...input,
          options: { ...options, deployEnvironment: '43' },
        }),
      /does not match the validated target/,
    );
    assert.throws(
      () =>
        revalidateProjectRoute({
          config,
          ...input,
          context: {
            ...prContext(),
            workflow_run: {
              ...prContext().workflow_run,
              conclusion: 'failure',
            },
          },
        }),
      /no longer authorized/,
    );
    writeFileSync(
      prStateFile,
      `${JSON.stringify(openPrState({ state: 'CLOSED' }))}\n`,
    );
    assert.throws(
      () => revalidateProjectRoute({ config, ...input }),
      /no longer authorized/,
    );
  } finally {
    cleanupTempDir(dir);
  }
});

test('cleanup revalidation is trusted, registry-driven and rejects disabled projects', () => {
  const options = {
    app: 'bb-score',
    operation: 'cleanup',
    environmentName: 'bb-score-cleanup',
    deployEnvironment: '42',
    prNumber: '42',
  };
  const result = revalidateProjectRoute({
    config,
    mode: 'cleanup',
    context: closeEvent(),
    options,
  });
  assert.equal(result.validated, true);
  assert.equal(result.concurrencyKey, 'pr-42');

  assert.throws(
    () =>
      revalidateProjectRoute({
        config,
        mode: 'cleanup',
        context: closeEvent(),
        options: { ...options, app: 'family-quest', environmentName: 'x' },
      }),
    /is not the allowlisted|no longer authorized/,
  );
  assert.throws(
    () =>
      revalidateProjectRoute({
        config,
        mode: 'cleanup',
        context: closeEvent({ action: 'opened' }),
        options,
      }),
    /no longer authorized/,
  );
});
