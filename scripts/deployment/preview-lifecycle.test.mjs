import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseGithubOutput } from '../ci/github-output.mjs';
import { loadDeploymentConfig } from './config.mjs';
import {
  createDeploymentProvenance,
  readDeploymentProvenance,
  updateDeploymentProvenance,
  validateDeploymentProvenance,
} from './deployment-provenance.mjs';
import {
  LIFECYCLE_ACTIONS,
  LIFECYCLE_DECISIONS,
  LIFECYCLE_OUTCOMES,
  decideCleanupAuthorization,
  decideCleanupRevalidation,
  decideDeploymentAuthorization,
  decidePostDeploymentReconciliation,
  executeLifecycleDelete,
  normalizeLivePullRequest,
} from './preview-lifecycle.mjs';
import {
  createCleanupRoutes,
  createDeploymentRoutes,
} from './route-deployment.mjs';
import {
  headSha,
  openPrState,
  prContext,
  prManifest,
  writeScenario,
} from './test-fixtures.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const scriptPath = join(
  workspaceRoot,
  'scripts/deployment/preview-lifecycle.mjs',
);
const provenanceScript = join(
  workspaceRoot,
  'scripts/deployment/deployment-provenance.mjs',
);
const config = loadDeploymentConfig(workspaceRoot);
const blog = config.applications.find((app) => app.name === 'blog');
const familyQuest = config.applications.find(
  (app) => app.name === 'family-quest',
);

function livePr(overrides = {}) {
  return {
    number: 42,
    state: 'open',
    base: {
      ref: 'main',
      repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
    },
    head: {
      sha: headSha,
      repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
    },
    ...overrides,
  };
}

function normalized(overrides = {}) {
  return normalizeLivePullRequest({
    prNumber: 42,
    liveState: livePr(overrides),
  });
}

const validBindingStatus = { status: 'valid' };
const validBinding = {
  app: 'blog',
  prNumber: 42,
  headSha,
  artifactSha: '3'.repeat(40),
  runId: 99,
  runAttempt: 1,
  environmentName: 'blog-preview',
  deployEnvironment: '42',
  swaName: 'blog-static-web-app',
  resourceGroup: 'blog-swa-rg',
  concurrencyKey: 'pr-42',
  artifactName: 'app-artifact-blog',
  credentialProfile: 'shared',
};

function provenanceFor(overrides = {}) {
  return createDeploymentProvenance({
    app: 'blog',
    pullRequestNumber: 42,
    headSha,
    artifactSha: '3'.repeat(40),
    runId: 99,
    target: {
      swaName: 'blog-static-web-app',
      resourceGroup: 'blog-swa-rg',
    },
    ...overrides,
  });
}

function provenanceResult(value, phase) {
  let updated = value ?? provenanceFor();
  if (phase === 'completed' || phase === 'failed') {
    updated = updateDeploymentProvenance(updated, 'mutating');
  }
  if (phase) {
    updated = updateDeploymentProvenance(updated, phase);
  }
  return { status: 'valid', provenance: updated };
}

function closeEvent() {
  return {
    action: 'closed',
    repository: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
    pull_request: {
      number: 42,
      state: 'closed',
      merged: false,
      base: {
        ref: 'main',
        repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
      },
      head: { repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' } },
    },
  };
}

test('normalizes trusted live PR state and classifies invalid or unavailable GitHub responses', () => {
  assert.equal(normalized().status, 'open');
  assert.equal(normalized({ state: 'closed' }).status, 'closed');
  assert.equal(
    normalizeLivePullRequest({
      prNumber: 42,
      liveError: 'HTTP 503 Service Unavailable',
    }).status,
    'unavailable',
  );
  assert.equal(
    normalizeLivePullRequest({
      prNumber: 42,
      liveState: livePr({ number: 43 }),
    }).status,
    'invalid',
  );
  assert.equal(
    normalizeLivePullRequest({
      prNumber: 42,
      liveState: livePr({
        head: { sha: headSha, repo: { full_name: 'fork/attacker' } },
      }),
    }).status,
    'invalid',
  );
  assert.equal(
    normalizeLivePullRequest({
      prNumber: 42,
      liveState: livePr({ state: 'merged' }),
    }).status,
    'invalid',
  );
});

test('deployment authorization distinguishes open, superseded, closed, disabled, invalid and GitHub outages', () => {
  const open = decideDeploymentAuthorization({
    app: blog,
    binding: validBinding,
    live: normalized(),
    bindingStatus: validBindingStatus,
  });
  assert.equal(open.decision, LIFECYCLE_DECISIONS.DEPLOY);
  assert.deepEqual(open.actions, [LIFECYCLE_ACTIONS.DEPLOY]);

  const superseded = decideDeploymentAuthorization({
    app: blog,
    binding: validBinding,
    live: normalized({
      head: {
        sha: 'a'.repeat(40),
        repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
      },
    }),
    bindingStatus: validBindingStatus,
  });
  assert.equal(superseded.decision, LIFECYCLE_DECISIONS.SKIP_SUPERSEDED);
  assert.equal(superseded.outcome, LIFECYCLE_OUTCOMES.SKIP);
  assert.ok(superseded.actions.includes(LIFECYCLE_ACTIONS.SUPPRESS_COMMENT));
  assert.ok(!superseded.actions.includes(LIFECYCLE_ACTIONS.DEPLOY));
  assert.ok(!superseded.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));

  const closed = decideDeploymentAuthorization({
    app: blog,
    binding: validBinding,
    live: normalized({ state: 'closed' }),
    bindingStatus: validBindingStatus,
  });
  assert.equal(closed.decision, LIFECYCLE_DECISIONS.CLEANUP_CLOSED);
  assert.ok(closed.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));
  assert.ok(!closed.actions.includes(LIFECYCLE_ACTIONS.DEPLOY));

  const disabled = decideDeploymentAuthorization({
    app: familyQuest,
    binding: validBinding,
    live: normalized({ state: 'closed' }),
    bindingStatus: validBindingStatus,
  });
  assert.equal(disabled.decision, LIFECYCLE_DECISIONS.SKIP_DISABLED);
  assert.ok(!disabled.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));

  const outage = decideDeploymentAuthorization({
    app: blog,
    binding: validBinding,
    live: normalizeLivePullRequest({ prNumber: 42, liveError: 'HTTP 503' }),
    bindingStatus: validBindingStatus,
  });
  assert.equal(outage.decision, LIFECYCLE_DECISIONS.FAIL_GITHUB_UNAVAILABLE);
  assert.equal(outage.outcome, LIFECYCLE_OUTCOMES.FAIL);
  assert.ok(!outage.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));

  const invalidBinding = decideDeploymentAuthorization({
    app: blog,
    binding: validBinding,
    live: normalized({ state: 'closed' }),
    bindingStatus: { status: 'invalid', reason: 'tampered binding' },
  });
  assert.equal(invalidBinding.decision, LIFECYCLE_DECISIONS.FAIL_INVALID_STATE);
  assert.ok(!invalidBinding.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));
});

test('cleanup lifecycle refuses deletion for reopened PRs, outages and failed validation', () => {
  const closed = decideCleanupAuthorization({
    app: blog,
    binding: validBinding,
    live: normalized({ state: 'closed' }),
    bindingStatus: validBindingStatus,
  });
  assert.equal(closed.decision, LIFECYCLE_DECISIONS.CLEANUP_CLOSED);
  assert.deepEqual(closed.actions, [LIFECYCLE_ACTIONS.DELETE_PREVIEW]);

  const reopened = decideCleanupAuthorization({
    app: blog,
    binding: validBinding,
    live: normalized(),
    bindingStatus: validBindingStatus,
  });
  assert.equal(reopened.decision, LIFECYCLE_DECISIONS.SKIP_REOPENED);
  assert.equal(reopened.outcome, LIFECYCLE_OUTCOMES.SKIP);
  assert.ok(!reopened.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));

  const outage = decideCleanupAuthorization({
    app: blog,
    binding: validBinding,
    live: normalizeLivePullRequest({ prNumber: 42, liveError: 'HTTP 500' }),
    bindingStatus: validBindingStatus,
  });
  assert.equal(outage.decision, LIFECYCLE_DECISIONS.FAIL_GITHUB_UNAVAILABLE);
  assert.ok(!outage.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));

  const invalid = decideCleanupAuthorization({
    app: blog,
    binding: validBinding,
    live: normalized({ state: 'closed' }),
    bindingStatus: { status: 'invalid', reason: 'invalid close event' },
  });
  assert.equal(invalid.decision, LIFECYCLE_DECISIONS.FAIL_INVALID_STATE);
  assert.ok(!invalid.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));

  const recheckReopened = decideCleanupRevalidation({
    app: blog,
    live: normalized(),
  });
  assert.equal(recheckReopened.decision, LIFECYCLE_DECISIONS.SKIP_REOPENED);
  assert.ok(
    !recheckReopened.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW),
  );
  const recheckClosed = decideCleanupRevalidation({
    app: blog,
    live: normalized({ state: 'closed' }),
  });
  assert.equal(recheckClosed.decision, LIFECYCLE_DECISIONS.CLEANUP_CLOSED);
});

test('post-deployment reconciliation handles partial failures, superseded open PRs and outages safely', () => {
  const common = {
    app: blog,
    binding: validBinding,
    provenanceResult: provenanceResult(undefined, 'completed'),
    deployOutcome: 'success',
    authorizationDecision: LIFECYCLE_DECISIONS.DEPLOY,
  };
  const keep = decidePostDeploymentReconciliation({
    ...common,
    live: normalized(),
  });
  assert.equal(keep.decision, LIFECYCLE_DECISIONS.KEEP_ACTIVE);
  assert.deepEqual(keep.actions, [LIFECYCLE_ACTIONS.COMMENT_PREVIEW_URL]);

  const closedAfterDeploy = decidePostDeploymentReconciliation({
    ...common,
    deployOutcome: 'failure',
    provenanceResult: provenanceResult(undefined, 'failed'),
    live: normalized({ state: 'closed' }),
  });
  assert.equal(closedAfterDeploy.decision, LIFECYCLE_DECISIONS.CLEANUP_CLOSED);
  assert.ok(
    closedAfterDeploy.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW),
  );
  assert.ok(
    closedAfterDeploy.actions.includes(LIFECYCLE_ACTIONS.SUPPRESS_COMMENT),
  );

  const partialOpenFailure = decidePostDeploymentReconciliation({
    ...common,
    deployOutcome: 'failure',
    provenanceResult: provenanceResult(undefined, 'failed'),
    live: normalized(),
  });
  assert.equal(
    partialOpenFailure.decision,
    LIFECYCLE_DECISIONS.FAIL_DEPLOYMENT_OPEN,
  );
  assert.equal(partialOpenFailure.outcome, LIFECYCLE_OUTCOMES.FAIL);
  assert.ok(
    !partialOpenFailure.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW),
  );
  assert.ok(
    partialOpenFailure.actions.includes(LIFECYCLE_ACTIONS.SUPPRESS_COMMENT),
  );

  const superseded = decidePostDeploymentReconciliation({
    ...common,
    live: normalized({
      head: {
        sha: 'b'.repeat(40),
        repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
      },
    }),
  });
  assert.equal(superseded.decision, LIFECYCLE_DECISIONS.SKIP_SUPERSEDED);
  assert.ok(
    !superseded.actions.includes(LIFECYCLE_ACTIONS.COMMENT_PREVIEW_URL),
  );
  assert.ok(!superseded.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));

  const outage = decidePostDeploymentReconciliation({
    ...common,
    live: normalizeLivePullRequest({ prNumber: 42, liveError: 'HTTP 503' }),
  });
  assert.equal(outage.decision, LIFECYCLE_DECISIONS.FAIL_GITHUB_UNAVAILABLE);
  assert.equal(outage.outcome, LIFECYCLE_OUTCOMES.FAIL);
  assert.ok(!outage.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));
  assert.ok(outage.actions.includes(LIFECYCLE_ACTIONS.SUPPRESS_COMMENT));

  const noMutation = decidePostDeploymentReconciliation({
    ...common,
    deployOutcome: 'failure',
    provenanceResult: { status: 'missing' },
    live: normalized({ state: 'closed' }),
  });
  assert.equal(noMutation.decision, LIFECYCLE_DECISIONS.NO_AZURE_MUTATION);
  assert.ok(!noMutation.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));

  const invalidProvenance = decidePostDeploymentReconciliation({
    ...common,
    provenanceResult: { status: 'invalid', reason: 'bad provenance' },
    live: normalized({ state: 'closed' }),
  });
  assert.equal(
    invalidProvenance.decision,
    LIFECYCLE_DECISIONS.FAIL_UNKNOWN_PROVENANCE,
  );
  assert.ok(
    !invalidProvenance.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW),
  );

  const foreignTarget = decidePostDeploymentReconciliation({
    ...common,
    provenanceResult: provenanceResult(
      provenanceFor({
        target: {
          swaName: 'bb-score-static-web-app',
          resourceGroup: 'bb-score-swa-rg',
        },
      }),
      'completed',
    ),
    live: normalized({ state: 'closed' }),
  });
  assert.equal(
    foreignTarget.decision,
    LIFECYCLE_DECISIONS.FAIL_UNKNOWN_PROVENANCE,
  );
  assert.ok(!foreignTarget.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));

  const productionBinding = decidePostDeploymentReconciliation({
    ...common,
    binding: { ...validBinding, deployEnvironment: 'production' },
    live: normalized({ state: 'closed' }),
  });
  assert.equal(
    productionBinding.decision,
    LIFECYCLE_DECISIONS.FAIL_INVALID_STATE,
  );
  assert.ok(
    !productionBinding.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW),
  );

  const unauthorized = decidePostDeploymentReconciliation({
    ...common,
    authorizationDecision: LIFECYCLE_DECISIONS.SKIP_SUPERSEDED,
    live: normalized({ state: 'closed' }),
  });
  assert.equal(unauthorized.decision, LIFECYCLE_DECISIONS.NO_AZURE_MUTATION);
  assert.ok(!unauthorized.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));
});

test('pending cleanup displaced by deployment is completed by deployment closed-state reconciliation', () => {
  const closedLive = normalized({ state: 'closed' });
  const delayedDeploymentDecision = decideDeploymentAuthorization({
    app: blog,
    binding: validBinding,
    live: closedLive,
    bindingStatus: validBindingStatus,
  });
  assert.equal(
    delayedDeploymentDecision.decision,
    LIFECYCLE_DECISIONS.CLEANUP_CLOSED,
  );
  const calls = [];
  const result = executeLifecycleDelete({
    config,
    appName: 'blog',
    prNumber: 42,
    decisionResult: delayedDeploymentDecision,
    runAz: (args) => {
      calls.push(args);
      if (args.includes('list')) {
        return { status: 0, stdout: '1\n', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(result.executionStatus, 'completed');
  assert.equal(result.cleanupStatus, 'deleted');
  assert.equal(calls.length, 2);
});

test('pipeline close-during-deploy, reopen ordering and outage recovery remain deterministic', () => {
  // Deployment started while open, PR closes during deploy.
  const deployedOpen = decidePostDeploymentReconciliation({
    app: blog,
    binding: validBinding,
    live: normalized({ state: 'closed' }),
    provenanceResult: provenanceResult(undefined, 'completed'),
    deployOutcome: 'success',
    authorizationDecision: LIFECYCLE_DECISIONS.DEPLOY,
  });
  assert.equal(deployedOpen.decision, LIFECYCLE_DECISIONS.CLEANUP_CLOSED);

  // Old cleanup arrives after PR reopened: skipped, no deletion.
  const staleCleanup = decideCleanupAuthorization({
    app: blog,
    binding: validBinding,
    live: normalized(),
    bindingStatus: validBindingStatus,
  });
  assert.equal(staleCleanup.decision, LIFECYCLE_DECISIONS.SKIP_REOPENED);
  assert.ok(!staleCleanup.actions.includes(LIFECYCLE_ACTIONS.DELETE_PREVIEW));

  // Reopened PR can deploy only when live head matches the manifest head.
  const reopenDeploy = decideDeploymentAuthorization({
    app: blog,
    binding: validBinding,
    live: normalized(),
    bindingStatus: validBindingStatus,
  });
  assert.equal(reopenDeploy.decision, LIFECYCLE_DECISIONS.DEPLOY);

  // Azure provider outage during an authorized delete is explicit and recoverable.
  const azureOutage = executeLifecycleDelete({
    config,
    appName: 'blog',
    prNumber: 42,
    decisionResult: {
      decision: LIFECYCLE_DECISIONS.CLEANUP_CLOSED,
      actions: [LIFECYCLE_ACTIONS.DELETE_PREVIEW],
    },
    runAz: () => ({
      status: 1,
      stderr: 'ERROR: (AuthorizationFailed) denied',
      stdout: '',
    }),
  });
  assert.equal(azureOutage.executionStatus, 'azure_unavailable');
  assert.equal(azureOutage.deleted, false);
  assert.match(azureOutage.recovery, /Inspect Azure authorization/);
});

test('provenance lifecycle validates, updates and rejects malformed records', () => {
  const created = provenanceFor();
  assert.equal(created.mutationAttempted, false);
  assert.equal(validateDeploymentProvenance(created).status, 'valid');
  const mutating = updateDeploymentProvenance(created, 'mutating');
  assert.equal(mutating.mutationAttempted, true);
  assert.equal(mutating.phase, 'mutating');
  const failed = updateDeploymentProvenance(mutating, 'failed');
  assert.equal(failed.mutationAttempted, true);
  assert.equal(failed.outcome, 'failed');
  assert.equal(
    validateDeploymentProvenance({ ...created, headSha: 'short' }).status,
    'invalid',
  );
});

test('lifecycle CLI emits typed decisions, outputs and fail-closed exit codes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-lifecycle-cli-'));
  try {
    const provenanceFile = join(dir, 'provenance.json');
    const init = spawnSync(
      process.execPath,
      [
        provenanceScript,
        'init',
        '--path',
        provenanceFile,
        '--app',
        'blog',
        '--pr-number',
        '42',
        '--head-sha',
        headSha,
        '--sha',
        '3'.repeat(40),
        '--run-id',
        '99',
        '--swa-name',
        'blog-static-web-app',
        '--resource-group',
        'blog-swa-rg',
      ],
      { cwd: workspaceRoot, encoding: 'utf8' },
    );
    assert.equal(init.status, 0, init.stderr);
    assert.equal(readDeploymentProvenance(provenanceFile).status, 'valid');
    spawnSync(
      process.execPath,
      [provenanceScript, 'mutating', '--path', provenanceFile],
      { cwd: workspaceRoot, encoding: 'utf8', check: true },
    );

    const closedState = join(dir, 'live.json');
    writeFileSync(closedState, JSON.stringify(livePr({ state: 'closed' })));
    const githubOutput = join(dir, 'github-output.txt');
    const reconcile = spawnSync(
      process.execPath,
      [
        scriptPath,
        'reconcile',
        '--workspace-root',
        workspaceRoot,
        '--app',
        'blog',
        '--binding',
        JSON.stringify(validBinding),
        '--pr-number',
        '42',
        '--live-state-file',
        closedState,
        '--provenance-file',
        provenanceFile,
        '--deploy-outcome',
        'failure',
        '--authorization-decision',
        'deploy',
        '--github-output',
        githubOutput,
      ],
      { cwd: workspaceRoot, encoding: 'utf8' },
    );
    assert.equal(reconcile.status, 0, reconcile.stderr);
    const body = JSON.parse(reconcile.stdout);
    assert.equal(body.decision, LIFECYCLE_DECISIONS.CLEANUP_CLOSED);
    const output = parseGithubOutput(readFileSync(githubOutput, 'utf8'));
    assert.equal(output.decision, 'cleanup_closed');
    assert.ok(JSON.parse(output.actions).includes('delete_preview'));

    const errorFile = join(dir, 'error.txt');
    writeFileSync(errorFile, 'HTTP 503 upstream unavailable');
    const cleanupContext = join(dir, 'close.json');
    writeFileSync(cleanupContext, JSON.stringify(closeEvent()));
    const cleanupRoutes = createCleanupRoutes({
      config,
      event: closeEvent(),
    });
    const cleanupBinding = cleanupRoutes.projectBindings.blog.cleanup;
    const outage = spawnSync(
      process.execPath,
      [
        scriptPath,
        'cleanup-plan',
        '--workspace-root',
        workspaceRoot,
        '--app',
        'blog',
        '--binding',
        JSON.stringify(cleanupBinding),
        '--context-file',
        cleanupContext,
        '--pr-number',
        '42',
        '--live-state-error-file',
        errorFile,
      ],
      { cwd: workspaceRoot, encoding: 'utf8' },
    );
    assert.equal(outage.status, 1);
    assert.equal(
      JSON.parse(outage.stdout).decision,
      LIFECYCLE_DECISIONS.FAIL_GITHUB_UNAVAILABLE,
    );
    assert.ok(!JSON.parse(outage.stdout).actions.includes('delete_preview'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runAuthorizeCli({ dir, binding, liveFile }) {
  const result = spawnSync(
    process.execPath,
    [
      scriptPath,
      'authorize-deploy',
      '--workspace-root',
      workspaceRoot,
      '--app',
      'blog',
      '--binding',
      JSON.stringify(binding),
      '--manifest',
      join(dir, 'manifest.json'),
      '--context-file',
      join(dir, 'context.json'),
      '--pr-number',
      '42',
      '--live-state-file',
      liveFile,
    ],
    { cwd: workspaceRoot, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('authorize-deploy CLI validates manifest, PR state and binding before deployment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-auth-cli-'));
  try {
    const manifest = prManifest({ runId: 77 });
    writeScenario(dir, manifest, prContext(), openPrState());
    const routes = createDeploymentRoutes({
      config,
      manifest,
      context: prContext(),
      prStateFile: join(dir, 'pr.json'),
    });
    const binding = routes.projectBindings.blog.preview;
    const live = join(dir, 'live.json');
    writeFileSync(
      live,
      JSON.stringify(
        livePr({
          head: {
            sha: headSha,
            repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
          },
        }),
      ),
    );
    const ok = runAuthorizeCli({ dir, binding, liveFile: live });
    assert.equal(ok.decision, LIFECYCLE_DECISIONS.DEPLOY);

    const stale = join(dir, 'stale.json');
    writeFileSync(
      stale,
      JSON.stringify(
        livePr({
          head: {
            sha: 'd'.repeat(40),
            repo: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
          },
        }),
      ),
    );
    const superseded = runAuthorizeCli({ dir, binding, liveFile: stale });
    assert.equal(superseded.decision, LIFECYCLE_DECISIONS.SKIP_SUPERSEDED);
    assert.ok(!superseded.actions.includes('delete_preview'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
