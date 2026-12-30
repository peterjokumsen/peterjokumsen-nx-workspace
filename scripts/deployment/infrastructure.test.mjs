import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadDeploymentConfig } from './config.mjs';
import {
  assertSupportedAzureCliVersion,
  buildInfrastructurePlanBinding,
  buildInfrastructurePlans,
  classifyWhatIfResult,
  compareFreshInfrastructurePlan,
  computePlanFingerprint,
  createInfrastructurePlan,
  getInfrastructureTargets,
  PLAN_INTEGRITY_KEY_ENV,
  provisionInfrastructurePlan,
  readPlanIntegrityKeyFromEnvironment,
  renderInfrastructureSummary,
  validateInfrastructurePlan,
} from './infrastructure.mjs';
import { createCliOnboardingAdapter } from './onboarding-adapters.mjs';
import {
  createFakeOnboardingAdapter,
  TEST_REPOSITORY,
  TEST_SUBSCRIPTION,
} from './onboarding-fixtures.mjs';
import {
  headSha,
  prContext,
  prManifest,
  pushContext,
  pushManifest,
} from './test-fixtures.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const config = loadDeploymentConfig(workspaceRoot);
const blog = config.applications.find((app) => app.name === 'blog');
const scriptPath = join(workspaceRoot, 'scripts/deployment/infrastructure.mjs');

function primarySwaId() {
  return `/subscriptions/${TEST_SUBSCRIPTION}/resourceGroups/blog-swa-rg/providers/Microsoft.Web/staticSites/blog-static-web-app`;
}

function primaryRgId() {
  return `/subscriptions/${TEST_SUBSCRIPTION}/resourceGroups/blog-swa-rg`;
}

function binding() {
  return buildInfrastructurePlanBinding({
    config,
    app: blog,
    manifest: pushManifest({
      infrastructureChanged: true,
      deployableProjects: ['blog'],
    }),
    subscriptionId: TEST_SUBSCRIPTION,
    workflowRunId: '101',
    workflowRunAttempt: '1',
    workspaceRoot,
  });
}

function planFor({
  payload,
  infrastructureChanged = true,
  planBinding = binding(),
} = {}) {
  return createInfrastructurePlan({
    binding: planBinding,
    payload,
    infrastructureChanged,
  });
}

const noOpPayload = {
  status: 'Succeeded',
  changes: [
    {
      changeType: 'NoChange',
      resourceId: primarySwaId(),
      resourceType: 'Microsoft.Web/staticSites',
      before: { secret: 'must-not-leak' },
      after: { secret: 'must-not-leak' },
      delta: [],
    },
  ],
};

const modifyPayload = {
  status: 'Succeeded',
  changes: [
    {
      changeType: 'Modify',
      resourceId: primarySwaId(),
      resourceType: 'Microsoft.Web/staticSites',
      before: { apiKey: 'sensitive-before' },
      after: { apiKey: 'sensitive-after' },
      delta: [
        {
          path: 'properties.stagingEnvironmentPolicy',
          before: 'Enabled',
          after: 'Disabled',
        },
      ],
    },
  ],
};

const missingPayload = {
  status: 'Succeeded',
  changes: [
    {
      changeType: 'Create',
      resourceId: primaryRgId(),
      resourceType: 'Microsoft.Resources/resourceGroups',
    },
    {
      changeType: 'Create',
      resourceId: primarySwaId(),
      resourceType: 'Microsoft.Web/staticSites',
    },
  ],
};

test('what-if classification distinguishes no-op, changed, missing, drifted, destructive and indeterminate', () => {
  const b = binding();
  const noop = classifyWhatIfResult({
    payload: noOpPayload,
    binding: b,
    infrastructureChanged: true,
  });
  assert.equal(noop.classification, 'verified-no-op');
  assert.equal(noop.incomplete, false);
  assert.equal(noop.destructive, false);
  assert.equal(JSON.stringify(noop).includes('must-not-leak'), false);

  const changed = classifyWhatIfResult({
    payload: modifyPayload,
    binding: b,
    infrastructureChanged: true,
  });
  assert.equal(changed.classification, 'changed');
  assert.equal(changed.destructive, false);
  assert.deepEqual(changed.changeSummary[0].propertyPaths, [
    'properties.stagingEnvironmentPolicy',
  ]);
  assert.equal(JSON.stringify(changed).includes('sensitive-'), false);
  assert.equal(Object.hasOwn(changed.changeSummary[0], 'before'), false);
  assert.equal(Object.hasOwn(changed.changeSummary[0], 'after'), false);

  const missing = classifyWhatIfResult({
    payload: missingPayload,
    binding: b,
    infrastructureChanged: true,
  });
  assert.equal(missing.classification, 'missing');
  assert.equal(missing.changeSummary.length, 2);

  const drifted = classifyWhatIfResult({
    payload: modifyPayload,
    binding: b,
    infrastructureChanged: false,
  });
  assert.equal(drifted.classification, 'drifted');

  const destructive = classifyWhatIfResult({
    payload: {
      status: 'Succeeded',
      changes: [
        {
          changeType: 'Delete',
          resourceId: primarySwaId(),
          resourceType: 'Microsoft.Web/staticSites',
        },
      ],
    },
    binding: b,
    infrastructureChanged: true,
  });
  assert.equal(destructive.destructive, true);
  assert.equal(destructive.classification, 'changed');
  assert.throws(
    () =>
      validateInfrastructurePlan({
        plan: planFor({
          payload: {
            changes: [{ changeType: 'Delete', resourceId: primarySwaId() }],
          },
        }),
        config,
        workspaceRoot,
      }),
    /destructive resource deletions/,
  );

  for (const payload of [
    { status: 'Succeeded' },
    { status: 'Failed', error: { message: 'api failed' } },
    { changes: [{ changeType: 'Unsupported', resourceId: primarySwaId() }] },
    { changes: [{ changeType: 'Ignore', resourceId: primarySwaId() }] },
    { changes: [{ changeType: 'Deploy', resourceId: primarySwaId() }] },
    { changes: [{ changeType: 'Modify' }] },
    null,
  ]) {
    const result = classifyWhatIfResult({
      payload,
      binding: b,
      infrastructureChanged: true,
    });
    assert.equal(
      result.classification,
      'indeterminate',
      JSON.stringify(payload),
    );
    assert.equal(result.incomplete, true);
    assert.ok(result.diagnostics.length > 0);
  }
});

test('infrastructure plan binds exact trusted commit, app, subscription, parameters, template digest and fingerprint', () => {
  const plan = planFor({ payload: modifyPayload });
  assert.equal(plan.kind, 'infrastructure-plan');
  assert.equal(plan.repository, TEST_REPOSITORY);
  assert.equal(plan.branch, 'main');
  assert.equal(plan.event, 'push');
  assert.equal(plan.source.commitSha, headSha);
  assert.equal(plan.target.subscriptionId, TEST_SUBSCRIPTION);
  assert.equal(plan.application.name, 'blog');
  assert.equal(plan.application.resourceGroup, 'blog-swa-rg');
  assert.equal(plan.application.swaName, 'blog-static-web-app');
  assert.equal(plan.bicep.template, '.biceps/main.bicep');
  assert.equal(plan.bicep.deploymentName, `blog.main.${headSha.slice(0, 7)}`);
  assert.equal(plan.bicep.parameters.appName, 'blog');
  assert.equal(plan.bicep.parameters.subDomain, 'blog');
  assert.equal(plan.workflow.runId, '101');
  assert.equal(plan.classification, 'changed');
  assert.equal(plan.planFingerprint, computePlanFingerprint(plan));
  assert.match(plan.changeIntegrity, /^[0-9a-f]{64}$/);
  assert.match(plan.planFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(plan.redacted, true);
  const serialized = JSON.stringify(plan);
  for (const sensitive of [
    'sensitive-before',
    'sensitive-after',
    'must-not-leak',
  ]) {
    assert.equal(serialized.includes(sensitive), false);
    assert.equal(
      serialized.includes(createHash('sha256').update(sensitive).digest('hex')),
      false,
    );
  }
  const summary = renderInfrastructureSummary({
    source: plan.source,
    target: plan.target,
    plans: [
      {
        app: 'blog',
        classification: plan.classification,
        incomplete: plan.incomplete,
        destructive: plan.destructive,
        changeCount: plan.changeSummary.length,
        plan,
      },
    ],
    skipped: [],
    hasChanges: true,
    rejected: false,
  });
  assert.equal(summary.includes('sensitive-before'), false);
  assert.equal(summary.includes('sensitive-after'), false);
  assert.equal(
    summary.includes(
      createHash('sha256').update('sensitive-before').digest('hex'),
    ),
    false,
  );

  const validated = validateInfrastructurePlan({
    plan,
    config,
    workspaceRoot,
    expected: {
      app: 'blog',
      subscriptionId: TEST_SUBSCRIPTION,
      currentMainSha: headSha,
      planRunId: '101',
    },
  });
  assert.equal(validated.valid, true);
  assert.equal(validated.action, 'provision');

  const noOp = validateInfrastructurePlan({
    plan: planFor({ payload: noOpPayload }),
    config,
    workspaceRoot,
    expected: {
      app: 'blog',
      subscriptionId: TEST_SUBSCRIPTION,
      currentMainSha: headSha,
      planRunId: '101',
    },
  });
  assert.equal(noOp.action, 'skip');
  assert.match(noOp.reason, /no-op/);

  const cases = [
    [{ currentMainSha: 'f'.repeat(40) }, /stale relative to current main/],
    [{ app: 'bb-score' }, /does not match requested/],
    [{ subscriptionId: 'other-sub' }, /explicit target/],
    [{ planRunId: '202' }, /workflow run provenance/],
  ];
  for (const [expected, pattern] of cases) {
    assert.throws(
      () =>
        validateInfrastructurePlan({
          plan,
          config,
          workspaceRoot,
          expected: {
            app: 'blog',
            subscriptionId: TEST_SUBSCRIPTION,
            currentMainSha: headSha,
            planRunId: '101',
            ...expected,
          },
        }),
      pattern,
    );
  }

  const wrongParams = structuredClone(plan);
  wrongParams.bicep.parameters.subDomain = 'evil';
  wrongParams.planFingerprint = computePlanFingerprint(wrongParams);
  assert.throws(
    () =>
      validateInfrastructurePlan({ plan: wrongParams, config, workspaceRoot }),
    /parameters do not match/,
  );
  const wrongDigest = structuredClone(plan);
  wrongDigest.templateDigest = '0'.repeat(64);
  wrongDigest.planFingerprint = computePlanFingerprint(wrongDigest);
  assert.throws(
    () =>
      validateInfrastructurePlan({ plan: wrongDigest, config, workspaceRoot }),
    /template digest is stale/,
  );
  const wrongFingerprint = structuredClone(plan);
  wrongFingerprint.planFingerprint = '0'.repeat(64);
  assert.throws(
    () =>
      validateInfrastructurePlan({
        plan: wrongFingerprint,
        config,
        workspaceRoot,
      }),
    /fingerprint does not match/,
  );
  const drifted = planFor({
    payload: modifyPayload,
    infrastructureChanged: false,
  });
  assert.throws(
    () => validateInfrastructurePlan({ plan: drifted, config, workspaceRoot }),
    /unapproved live drift/,
  );
  const incomplete = planFor({ payload: { status: 'Succeeded' } });
  assert.throws(
    () =>
      validateInfrastructurePlan({ plan: incomplete, config, workspaceRoot }),
    /incomplete or indeterminate/,
  );
  const leakyPlan = structuredClone(plan);
  leakyPlan.changeSummary[0].before = { secret: 'x' };
  leakyPlan.planFingerprint = computePlanFingerprint(leakyPlan);
  assert.throws(
    () =>
      validateInfrastructurePlan({
        plan: leakyPlan,
        config,
        workspaceRoot,
      }),
    /malformed or exposes before\/after values/,
  );
});

test('infrastructure target selection enforces trusted registry, eligibility and Family Quest exclusion', () => {
  const infraManifest = pushManifest({
    infrastructureChanged: true,
    affectedProjects: ['blog', 'bb-score', 'family-quest'],
    deployableProjects: ['blog', 'bb-score', 'family-quest'],
  });
  const selection = getInfrastructureTargets({
    config,
    manifest: infraManifest,
  });
  assert.deepEqual(
    selection.targets.map((app) => app.name),
    ['bb-score', 'blog'],
  );
  assert.ok(
    selection.skipped.some(
      (entry) =>
        entry.app === 'family-quest' && /Activation-gated/.test(entry.reason),
    ),
  );
  const none = getInfrastructureTargets({
    config,
    manifest: pushManifest({ infrastructureChanged: false }),
  });
  assert.deepEqual(none.targets, []);
  assert.match(none.reason, /not changed/);

  const disabledConfig = structuredClone(config);
  disabledConfig.applications.find((app) => app.name === 'blog').enabled =
    false;
  const disabled = getInfrastructureTargets({
    config: disabledConfig,
    manifest: pushManifest({
      infrastructureChanged: true,
      deployableProjects: ['blog'],
    }),
  });
  assert.deepEqual(disabled.targets, []);
  assert.match(disabled.skipped[0].reason, /disabled/);

  assert.throws(
    () =>
      getInfrastructureTargets({
        config,
        manifest: pushManifest({
          infrastructureChanged: true,
          affectedProjects: ['unknown-app'],
          deployableProjects: ['unknown-app'],
        }),
      }),
    /not registered/,
  );
});

test('infrastructure what-if plan generation requires trusted main push context and uses ProviderNoRbac', async () => {
  const manifest = pushManifest({
    infrastructureChanged: true,
    deployableProjects: ['blog'],
  });
  const context = pushContext();
  const harness = createFakeOnboardingAdapter({
    resourceGroup: {
      id: primaryRgId(),
      name: 'blog-swa-rg',
      location: 'westeurope',
    },
    staticWebApp: {
      id: primarySwaId(),
      name: 'blog-static-web-app',
      resourceGroup: 'blog-swa-rg',
      skuName: 'Free',
      skuTier: 'Free',
      stagingEnvironmentPolicy: 'Enabled',
    },
  });
  const whatIfCalls = [];
  harness.adapter.runBicepWhatIf = async (args) => {
    whatIfCalls.push(args);
    return modifyPayload;
  };
  const result = await buildInfrastructurePlans({
    manifest,
    context,
    currentMainSha: headSha,
    subscriptionId: TEST_SUBSCRIPTION,
    workflowRunId: '101',
    workflowRunAttempt: '1',
    workspaceRoot,
    adapter: harness.adapter,
  });
  assert.equal(result.hasChanges, true);
  assert.equal(result.rejected, false);
  assert.deepEqual(result.targets, ['blog']);
  assert.equal(result.plans.length, 1);
  assert.equal(result.plans[0].classification, 'changed');
  assert.equal(whatIfCalls.length, 1);
  assert.equal(whatIfCalls[0].validationLevel, 'ProviderNoRbac');
  assert.equal(whatIfCalls[0].subscriptionId, TEST_SUBSCRIPTION);
  assert.equal(result.validationLevel, 'ProviderNoRbac');
  assert.equal(result.minimumAzureCliVersion, '2.76.0');
  assert.equal(JSON.stringify(result).includes('sensitive-'), false);

  for (const [label, overrides] of [
    [
      'pull request',
      {
        manifest: prManifest({
          infrastructureChanged: true,
          deployableProjects: ['blog', 'family-quest'],
        }),
        context: prContext(),
      },
    ],
    [
      'failed CI',
      {
        manifest,
        context: pushContext({
          workflow_run: {
            ...pushContext().workflow_run,
            conclusion: 'failure',
          },
        }),
      },
    ],
    [
      'untrusted repository',
      {
        manifest,
        context: pushContext({
          workflow_run: {
            ...pushContext().workflow_run,
            head_repository: { full_name: 'fork/attacker' },
          },
        }),
      },
    ],
  ]) {
    await assert.rejects(
      () =>
        buildInfrastructurePlans({
          manifest: overrides.manifest,
          context: overrides.context,
          currentMainSha: headSha,
          subscriptionId: TEST_SUBSCRIPTION,
          workflowRunId: '101',
          workflowRunAttempt: '1',
          workspaceRoot,
          adapter: harness.adapter,
        }),
      /./,
      label,
    );
  }
  await assert.rejects(
    () =>
      buildInfrastructurePlans({
        manifest,
        context,
        currentMainSha: 'f'.repeat(40),
        subscriptionId: TEST_SUBSCRIPTION,
        workflowRunId: '101',
        workflowRunAttempt: '1',
        workspaceRoot,
        adapter: harness.adapter,
      }),
    /superseded/,
  );
  await assert.rejects(
    () =>
      buildInfrastructurePlans({
        manifest,
        context,
        currentMainSha: headSha,
        expectedCommitSha: 'f'.repeat(40),
        subscriptionId: TEST_SUBSCRIPTION,
        workflowRunId: '101',
        workflowRunAttempt: '1',
        workspaceRoot,
        adapter: harness.adapter,
      }),
    /validated trust routing commit/,
  );
});

test('plan fingerprint binds normalized what-if values and full provenance without exposing secrets', () => {
  const key = 'k'.repeat(64);
  const basePayload = {
    status: 'Succeeded',
    changes: [
      {
        changeType: 'Modify',
        resourceId: primarySwaId(),
        resourceType: 'Microsoft.Web/staticSites',
        before: { b: 2, a: 'unchanged-secret' },
        after: { z: [1, 2], a: true },
        delta: [
          {
            path: 'properties.tags',
            propertyChangeType: 'Modify',
            before: 'old-secret',
            after: 'new-secret',
          },
          { path: 'properties.sku', before: 1, after: 2 },
        ],
      },
    ],
  };
  const plan = createInfrastructurePlan({
    binding: binding(),
    payload: basePayload,
    integrityKey: key,
  });
  const equivalentPayload = {
    changes: [
      {
        delta: [
          { after: 2, before: 1, path: 'properties.sku' },
          {
            after: 'new-secret',
            before: 'old-secret',
            propertyChangeType: 'Modify',
            path: 'properties.tags',
          },
        ],
        after: { a: true, z: [1, 2] },
        before: { a: 'unchanged-secret', b: 2 },
        resourceType: 'Microsoft.Web/staticSites',
        resourceId: primarySwaId(),
        changeType: 'modify',
      },
    ],
    status: 'Succeeded',
  };
  const equivalent = createInfrastructurePlan({
    binding: binding(),
    payload: equivalentPayload,
    integrityKey: key,
  });
  assert.equal(plan.changeIntegrity, equivalent.changeIntegrity);
  assert.equal(plan.planFingerprint, equivalent.planFingerprint);

  const differentValuePayload = structuredClone(basePayload);
  differentValuePayload.changes[0].delta[0].after = 'other-secret';
  const differentValue = createInfrastructurePlan({
    binding: binding(),
    payload: differentValuePayload,
    integrityKey: key,
  });
  assert.notEqual(differentValue.changeIntegrity, plan.changeIntegrity);
  assert.notEqual(differentValue.planFingerprint, plan.planFingerprint);

  const differentTypePayload = structuredClone(basePayload);
  differentTypePayload.changes[0].delta[1].before = '1';
  const differentType = createInfrastructurePlan({
    binding: binding(),
    payload: differentTypePayload,
    integrityKey: key,
  });
  assert.notEqual(differentType.changeIntegrity, plan.changeIntegrity);

  const differentKey = createInfrastructurePlan({
    binding: binding(),
    payload: basePayload,
    integrityKey: 's'.repeat(64),
  });
  assert.notEqual(differentKey.planFingerprint, plan.planFingerprint);

  const serialized = JSON.stringify(plan);
  const summary = renderInfrastructureSummary({
    source: plan.source,
    target: plan.target,
    plans: [
      {
        app: 'blog',
        classification: plan.classification,
        incomplete: plan.incomplete,
        destructive: plan.destructive,
        changeCount: plan.changeSummary.length,
        plan,
      },
    ],
    skipped: [],
    hasChanges: true,
    rejected: false,
  });
  for (const sensitive of [
    'unchanged-secret',
    'old-secret',
    'new-secret',
    'other-secret',
  ]) {
    assert.equal(serialized.includes(sensitive), false);
    assert.equal(summary.includes(sensitive), false);
    assert.equal(
      serialized.includes(createHash('sha256').update(sensitive).digest('hex')),
      false,
    );
  }

  const variations = [
    (entry) => {
      entry.source.commitSha = 'a'.repeat(40);
    },
    (entry) => {
      entry.source.baseSha = 'b'.repeat(40);
    },
    (entry) => {
      entry.source.ciRunId = '100';
    },
    (entry) => {
      entry.source.ciRunAttempt = '2';
    },
    (entry) => {
      entry.workflow.runId = '202';
    },
    (entry) => {
      entry.workflow.runAttempt = '2';
    },
    (entry) => {
      entry.templateDigest = 'c'.repeat(64);
    },
    (entry) => {
      entry.bicep.parameters.subDomain = 'other';
    },
    (entry) => {
      entry.application.name = 'bb-score';
    },
    (entry) => {
      entry.target.subscriptionId = 'other-sub';
    },
  ];
  for (const varyBinding of variations) {
    const variantBinding = binding();
    varyBinding(variantBinding);
    const variantPlan = createInfrastructurePlan({
      binding: variantBinding,
      payload: basePayload,
      integrityKey: key,
    });
    assert.notEqual(variantPlan.planFingerprint, plan.planFingerprint);
  }

  const validated = validateInfrastructurePlan({
    plan,
    config,
    workspaceRoot,
    integrityKey: key,
  });
  assert.equal(validated.valid, true);
  assert.throws(
    () =>
      validateInfrastructurePlan({
        plan,
        config,
        workspaceRoot,
        integrityKey: 's'.repeat(64),
      }),
    /fingerprint does not match/,
  );
  assert.throws(
    () => readPlanIntegrityKeyFromEnvironment({}),
    /Missing or short INFRASTRUCTURE_PLAN_INTEGRITY_KEY/,
  );
  assert.throws(
    () =>
      readPlanIntegrityKeyFromEnvironment({
        [PLAN_INTEGRITY_KEY_ENV]: 'too-short',
      }),
    /Missing or short INFRASTRUCTURE_PLAN_INTEGRITY_KEY/,
  );
  assert.equal(
    readPlanIntegrityKeyFromEnvironment({
      [PLAN_INTEGRITY_KEY_ENV]: 'z'.repeat(64),
    }),
    'z'.repeat(64),
  );
});

test('provisioning revalidates fresh plan after approval and deploys only when unchanged', async () => {
  const approved = planFor({ payload: modifyPayload });
  const freshPayload = {
    status: 'Succeeded',
    changes: modifyPayload.changes,
  };
  function setupHarness({
    fresh = freshPayload,
    accountSubscription = TEST_SUBSCRIPTION,
  } = {}) {
    const harness = createFakeOnboardingAdapter({
      account: {
        subscriptionId: accountSubscription,
        tenantId: 'tenant-1',
        name: 'Test',
      },
    });
    const calls = [];
    harness.adapter.runBicepWhatIf = async (args) => {
      calls.push({ method: 'runBicepWhatIf', args });
      return fresh;
    };
    const originalDeploy = harness.adapter.deployBicep;
    harness.adapter.deployBicep = async (args) => {
      calls.push({ method: 'deployBicep', args });
      return originalDeploy(args);
    };
    return { harness, calls };
  }
  const { harness, calls } = setupHarness();
  const result = await provisionInfrastructurePlan({
    plan: approved,
    config,
    workspaceRoot,
    subscriptionId: TEST_SUBSCRIPTION,
    currentMainSha: headSha,
    planRunId: '101',
    adapter: harness.adapter,
  });
  assert.equal(result.status, 'provisioned');
  assert.equal(result.verified, true);
  assert.equal(result.classification, 'changed');
  const whatIfCall = calls.find((call) => call.method === 'runBicepWhatIf');
  assert.equal(whatIfCall.args.validationLevel, 'Provider');
  const deployCall = calls.find((call) => call.method === 'deployBicep');
  assert.equal(Object.hasOwn(deployCall.args, 'mode'), false);
  assert.equal(
    deployCall.args.bicep.deploymentName,
    approved.bicep.deploymentName,
  );

  const noOp = planFor({ payload: noOpPayload });
  const noOpHarness = createFakeOnboardingAdapter();
  const skipped = await provisionInfrastructurePlan({
    plan: noOp,
    config,
    workspaceRoot,
    subscriptionId: TEST_SUBSCRIPTION,
    currentMainSha: headSha,
    planRunId: '101',
    adapter: noOpHarness.adapter,
  });
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.action, 'skip');
  assert.equal(noOpHarness.calls.length, 0);

  const staleChanges = setupHarness({
    fresh: {
      status: 'Succeeded',
      changes: [
        {
          changeType: 'Modify',
          resourceId: primarySwaId(),
          delta: [{ path: 'properties.tags.env', before: 'a', after: 'b' }],
        },
      ],
    },
  });
  await assert.rejects(
    () =>
      provisionInfrastructurePlan({
        plan: approved,
        config,
        workspaceRoot,
        subscriptionId: TEST_SUBSCRIPTION,
        currentMainSha: headSha,
        planRunId: '101',
        adapter: staleChanges.harness.adapter,
      }),
    /changed after approval/,
  );
  assert.equal(
    staleChanges.calls.some((call) => call.method === 'deployBicep'),
    false,
  );

  const samePathDifferentValue = setupHarness({
    fresh: {
      status: 'Succeeded',
      changes: [
        {
          changeType: 'Modify',
          resourceId: primarySwaId(),
          delta: [
            {
              path: 'properties.stagingEnvironmentPolicy',
              before: 'Enabled',
              after: 'Custom',
            },
          ],
        },
      ],
    },
  });
  await assert.rejects(
    () =>
      provisionInfrastructurePlan({
        plan: approved,
        config,
        workspaceRoot,
        subscriptionId: TEST_SUBSCRIPTION,
        currentMainSha: headSha,
        planRunId: '101',
        adapter: samePathDifferentValue.harness.adapter,
      }),
    /changed after approval/,
  );
  assert.equal(
    samePathDifferentValue.calls.some((call) => call.method === 'deployBicep'),
    false,
  );

  const freshNoOp = setupHarness({ fresh: noOpPayload });
  await assert.rejects(
    () =>
      provisionInfrastructurePlan({
        plan: approved,
        config,
        workspaceRoot,
        subscriptionId: TEST_SUBSCRIPTION,
        currentMainSha: headSha,
        planRunId: '101',
        adapter: freshNoOp.harness.adapter,
      }),
    /changed after approval/,
  );
  assert.equal(
    freshNoOp.calls.some((call) => call.method === 'deployBicep'),
    false,
  );

  const wrongAccount = setupHarness({ accountSubscription: 'other-sub' });
  await assert.rejects(
    () =>
      provisionInfrastructurePlan({
        plan: approved,
        config,
        workspaceRoot,
        subscriptionId: TEST_SUBSCRIPTION,
        currentMainSha: headSha,
        planRunId: '101',
        adapter: wrongAccount.harness.adapter,
      }),
    /subscription does not match/,
  );
  assert.equal(
    wrongAccount.calls.some((call) => call.method === 'deployBicep'),
    false,
  );

  const failing = setupHarness();
  failing.harness.failNext('deployBicep');
  await assert.rejects(
    () =>
      provisionInfrastructurePlan({
        plan: approved,
        config,
        workspaceRoot,
        subscriptionId: TEST_SUBSCRIPTION,
        currentMainSha: headSha,
        planRunId: '101',
        adapter: failing.harness.adapter,
      }),
    /Injected deployBicep failure/,
  );

  const wrongApp = setupHarness();
  await assert.rejects(
    () =>
      provisionInfrastructurePlan({
        plan: approved,
        config,
        workspaceRoot,
        expectedApp: 'bb-score',
        subscriptionId: TEST_SUBSCRIPTION,
        currentMainSha: headSha,
        planRunId: '101',
        adapter: wrongApp.harness.adapter,
      }),
    /does not match requested/,
  );
  assert.equal(
    wrongApp.calls.some((call) => call.method === 'deployBicep'),
    false,
  );
});

test('fresh plan comparison rejects approve-time changes and stale fingerprints', () => {
  const approved = planFor({ payload: modifyPayload });
  const fresh = structuredClone(approved);
  assert.doesNotThrow(() =>
    compareFreshInfrastructurePlan({
      approvedPlan: approved,
      freshPlan: fresh,
    }),
  );
  fresh.bicep.parameters.subDomain = 'other';
  fresh.planFingerprint = computePlanFingerprint(fresh);
  assert.throws(
    () =>
      compareFreshInfrastructurePlan({
        approvedPlan: approved,
        freshPlan: fresh,
      }),
    /changed after approval/,
  );
});

test('CLI adapter generates exact supported Azure CLI arguments for what-if and subscription deployment', async () => {
  const calls = [];
  const adapter = createCliOnboardingAdapter({
    runCommand: (command, args) => {
      calls.push({ command, args });
      return { status: 0, stdout: '{"changes":[]}\n', stderr: '' };
    },
  });
  const bicep = {
    template: '.biceps/main.bicep',
    location: 'westeurope',
    deploymentName: 'blog.main.1234567',
    parameters: { appName: 'blog', subDomain: 'blog' },
  };
  await adapter.runBicepWhatIf({
    bicep,
    subscriptionId: TEST_SUBSCRIPTION,
    validationLevel: 'ProviderNoRbac',
  });
  assert.equal(calls[0].command, 'az');
  assert.deepEqual(calls[0].args, [
    'deployment',
    'sub',
    'what-if',
    '--name',
    bicep.deploymentName,
    '--location',
    bicep.location,
    '--template-file',
    bicep.template,
    '--subscription',
    TEST_SUBSCRIPTION,
    '--validation-level',
    'ProviderNoRbac',
    '--no-pretty-print',
    '--parameters',
    'appName=blog',
    'subDomain=blog',
    '--output',
    'json',
  ]);

  await adapter.deployBicep({
    bicep,
    subscriptionId: TEST_SUBSCRIPTION,
  });
  assert.equal(calls[1].command, 'az');
  assert.deepEqual(calls[1].args, [
    'deployment',
    'sub',
    'create',
    '--name',
    bicep.deploymentName,
    '--location',
    bicep.location,
    '--template-file',
    bicep.template,
    '--subscription',
    TEST_SUBSCRIPTION,
    '--parameters',
    'appName=blog',
    'subDomain=blog',
    '--output',
    'json',
  ]);
  assert.equal(calls[1].args.includes('--mode'), false);
});

test('Azure CLI version gate requires 2.76.0 or later and CLI check is enforced', () => {
  assert.equal(assertSupportedAzureCliVersion('2.76.0'), '2.76.0');
  assert.equal(assertSupportedAzureCliVersion('2.77.1'), '2.77.1');
  assert.throws(() => assertSupportedAzureCliVersion('2.75.9'), /unsupported/);
  assert.throws(() => assertSupportedAzureCliVersion('invalid'), /Unsupported/);

  for (const [version, expectedStatus] of [
    ['2.76.0', 0],
    ['2.75.0', 1],
  ]) {
    const dir = mkdtempSync(join(tmpdir(), 'az-cli-version-'));
    try {
      const az = join(dir, 'az');
      writeFileSync(
        az,
        `#!/bin/sh\nprintf '%s\\n' '{"azure-cli":"${version}"}'\n`,
      );
      chmodSync(az, 0o755);
      const result = spawnSync(process.execPath, [scriptPath, 'check-cli'], {
        cwd: workspaceRoot,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      });
      assert.equal(result.status, expectedStatus, result.stderr);
      if (expectedStatus === 0) {
        assert.equal(JSON.parse(result.stdout).version, version);
        assert.equal(JSON.parse(result.stdout).minimum, '2.76.0');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
