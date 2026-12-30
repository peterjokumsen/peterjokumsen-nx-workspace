import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import test from 'node:test';
import { executeOnboarding } from './onboarding-execute.mjs';
import {
  TEST_REPOSITORY,
  TEST_SUBSCRIPTION,
  TEST_TENANT,
  createFakeOnboardingAdapter,
  liveOnboardingOptions,
  onboardingOptions,
  writeSyntheticWorkspace,
} from './onboarding-fixtures.mjs';
import {
  buildOnboardingPlan,
  deterministicGuid,
  onboardingUsage,
  parseOnboardingArgs,
  validateOnboardingOptions,
  validateOnboardingPlan,
} from './onboarding-plan.mjs';
import {
  collectOnboardingState,
  createOnboardingExecution,
} from './onboarding-state.mjs';
import { runOnboarding } from './setup-deployment.mjs';

const MUTATING_METHODS = new Set([
  'deployBicep',
  'createAppRegistration',
  'createServicePrincipal',
  'createFederatedCredential',
  'createRoleDefinition',
  'createRoleAssignment',
  'createEnvironment',
  'createBranchPolicy',
  'setEnvironmentSecret',
]);

function withWorkspace(t, mutateConfig) {
  const dir = writeSyntheticWorkspace(mutateConfig);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withBaseWorkspace(t) {
  return withWorkspace(t, (config) => {
    config.applications.pop();
  });
}

function buildPlanFor(dir, extraArgs = []) {
  const options = onboardingOptions(dir, extraArgs);
  return {
    options,
    plan: buildOnboardingPlan({
      appName: 'my-app',
      options,
      workspaceRoot: dir,
    }),
  };
}

function buildLivePlan(dir, extraArgs = []) {
  const options = liveOnboardingOptions(dir, extraArgs);
  return {
    options,
    plan: buildOnboardingPlan({
      appName: 'my-app',
      options,
      workspaceRoot: dir,
    }),
  };
}

async function prepareExecution({ plan, harness }) {
  const state = await collectOnboardingState({
    plan,
    adapter: harness.adapter,
  });
  return {
    state,
    execution: createOnboardingExecution({ plan, state }),
  };
}

test('synthetic registry app resolves reusable plan with existing-design resources, identities and cost guardrails', (t) => {
  const dir = withWorkspace(t);
  const { plan } = buildPlanFor(dir);
  assert.equal(plan.mode, 'dry-run');
  assert.equal(plan.target.app, 'my-app');
  assert.equal(plan.target.repository, TEST_REPOSITORY);
  assert.equal(plan.target.repositoryExplicit, false);
  assert.equal(plan.target.subscriptionId, null);
  assert.equal(plan.application.previewEnabled, true);
  assert.equal(plan.application.cleanupEnabled, true);
  assert.equal(plan.application.productionEnabled, true);
  assert.equal(plan.application.environments.staging, null);
  assert.equal(plan.resources.resourceGroup.name, 'my-app-swa-rg');
  assert.equal(plan.resources.staticWebApp.name, 'my-app-static-web-app');
  assert.equal(plan.resources.staticWebApp.sku, 'Free');
  assert.equal(plan.resources.staticWebApp.tier, 'Free');
  assert.equal(
    plan.resources.staticWebApp.previewPolicy,
    'native-preview-on-same-swa',
  );
  assert.equal(plan.bicep.template, '.biceps/main.bicep');
  assert.equal(plan.bicep.deploymentName, 'my-app-onboarding');
  assert.equal(plan.bicep.parameters.appName, 'my-app');
  assert.equal(plan.bicep.parameters.subDomain, 'my-app');
  assert.equal(plan.bicep.parameters.location, 'westeurope');
  assert.equal(plan.bicep.parameters.dailyQuotaGb, '0.05');
  assert.equal(plan.bicep.parameters.appInsightsSamplingPercentage, '50');
  assert.deepEqual(
    plan.environments.map((environment) => environment.name),
    ['my-app-cleanup', 'my-app-preview', 'my-app-production'],
  );
  assert.deepEqual(
    plan.identities.map((identity) => identity.identityName),
    [
      'my-app-cleanup-deployer',
      'my-app-preview-deployer',
      'my-app-production-deployer',
    ],
  );
  assert.equal(plan.identities.length, 3);
  assert.equal(new Set(plan.federations.map((entry) => entry.subject)).size, 3);
  for (const identity of plan.identities) {
    assert.equal(
      identity.oidc.issuer,
      'https://token.actions.githubusercontent.com',
    );
    assert.equal(identity.oidc.audience, 'api://AzureADTokenExchange');
    assert.equal(
      identity.oidc.subject,
      `repo:${TEST_REPOSITORY}:environment:${identity.environment}`,
    );
    assert.equal(
      identity.secretNames.clientId,
      `${identity.environment.toUpperCase().replaceAll('-', '_')}_AZURE_CLIENT_ID`,
    );
    assert.equal(
      identity.rbac.assignmentScope.endsWith(
        `/providers/Microsoft.Web/staticSites/my-app-static-web-app`,
      ),
      true,
    );
    assert.equal(
      identity.rbac.assignableScope.includes('/resourceGroups/my-app-swa-rg'),
      true,
    );
    assert.ok(
      identity.rbac.actions.every(
        (action) =>
          action.startsWith('Microsoft.Web/staticSites/') &&
          !action.includes('*'),
      ),
    );
  }
  const cleanup = plan.identities.find(
    (entry) => entry.operation === 'cleanup',
  );
  const production = plan.identities.find(
    (entry) => entry.operation === 'production',
  );
  assert.ok(
    !cleanup.rbac.actions.includes(
      'Microsoft.Web/staticSites/listSecrets/action',
    ),
  );
  assert.ok(
    !production.rbac.actions.includes(
      'Microsoft.Web/staticSites/builds/delete',
    ),
  );
  assert.ok(
    production.rbac.actions.includes(
      'Microsoft.Web/staticSites/listSecrets/action',
    ),
  );
  assert.equal(plan.costGuardrails.sku, 'Free');
  assert.equal(plan.costGuardrails.resourceGroupCount, 1);
  assert.equal(plan.costGuardrails.staticWebAppCount, 1);
  assert.equal(plan.costGuardrails.dedicatedPreviewResourceCount, 0);
  assert.equal(plan.costGuardrails.paidTiersAllowed, false);
  assert.deepEqual(plan.costGuardrails.telemetry, {
    dailyQuotaGb: '0.05',
    appInsightsSamplingPercentage: '50',
  });
  assert.equal(plan.activation.deployTriggered, false);
  assert.equal(plan.activation.productionActivated, false);
  assert.equal(plan.activation.familyQuestActivated, false);
  assert.equal(plan.activation.stagingEnvironmentCreated, false);
  assert.equal(plan.sharedTokenRisk.required, true);
  assert.equal(plan.sharedTokenRisk.acknowledged, false);
  assert.equal(validateOnboardingPlan(plan).valid, true);
  assert.equal(deterministicGuid('stable'), deterministicGuid('stable'));
  assert.notEqual(deterministicGuid('stable'), deterministicGuid('other'));
});

test('CLI input parsing and target/apply acknowledgments fail closed', (t) => {
  const dir = withWorkspace(t);
  const parsed = parseOnboardingArgs(
    [
      '--app',
      'my-app',
      '--subscription=sub-1',
      '--repository',
      TEST_REPOSITORY,
      '--preflight',
      '--workspace-root',
      dir,
    ],
    { cwd: dir },
  );
  assert.equal(parsed.app, 'my-app');
  assert.equal(parsed.subscription, 'sub-1');
  assert.equal(parsed.repository, TEST_REPOSITORY);
  assert.equal(parsed.preflight, true);
  assert.equal(validateOnboardingOptions(parsed).mode, 'preflight');
  assert.match(onboardingUsage(), /deployment:setup -- --app/);

  for (const [argv, pattern] of [
    [['--bogus'], /Unknown onboarding/],
    [['--app'], /requires a value/],
    [['--app', 'my-app', '--apply=true'], /does not take a value/],
    [['--app', 'my-app', '--app', 'other'], /Duplicate onboarding/],
    [['positional'], /Unexpected onboarding argument/],
    [['--app', 'my-app', '--preflight'], /--subscription is required/],
    [
      ['--app', 'my-app', '--subscription', 'sub-1', '--preflight'],
      /Explicit --repository/,
    ],
    [
      [
        '--app',
        'my-app',
        '--subscription',
        'sub-1',
        '--repository',
        'other/repo',
      ],
      /trusted repository/,
    ],
    [
      [
        '--app',
        'my-app',
        '--subscription',
        'sub-1',
        '--repository',
        TEST_REPOSITORY,
        '--apply',
        '--what-if',
      ],
      /cannot be combined/,
    ],
  ]) {
    assert.throws(
      () => validateOnboardingOptions(parseOnboardingArgs(argv)),
      pattern,
      argv.join(' '),
    );
  }

  const applyWithoutAck = onboardingOptions(dir, [
    '--subscription',
    TEST_SUBSCRIPTION,
    '--repository',
    TEST_REPOSITORY,
    '--apply',
  ]);
  const plan = buildOnboardingPlan({
    appName: 'my-app',
    options: applyWithoutAck,
    workspaceRoot: dir,
  });
  assert.throws(
    () => validateOnboardingPlan(plan),
    /acknowledge-shared-token-risk/,
  );
  const acknowledged = onboardingOptions(dir, [
    '--subscription',
    TEST_SUBSCRIPTION,
    '--repository',
    TEST_REPOSITORY,
    '--acknowledge-shared-token-risk',
    '--apply',
  ]);
  const ackPlan = buildOnboardingPlan({
    appName: 'my-app',
    options: acknowledged,
    workspaceRoot: dir,
  });
  assert.equal(ackPlan.target.subscriptionId, TEST_SUBSCRIPTION);
  assert.equal(ackPlan.target.repositoryExplicit, true);
  assert.equal(ackPlan.sharedTokenRisk.acknowledged, true);
  assert.equal(validateOnboardingPlan(ackPlan).valid, true);
  assert.ok(
    ackPlan.identities.every((identity) =>
      identity.rbac.assignmentScope.startsWith(
        `/subscriptions/${TEST_SUBSCRIPTION}/resourceGroups/my-app-swa-rg/`,
      ),
    ),
  );
});

test('unknown, disabled, gated and unsupported operations fail closed', (t) => {
  const dir = withWorkspace(t);
  const options = onboardingOptions(dir);
  assert.throws(
    () =>
      buildOnboardingPlan({
        appName: 'unknown-app',
        options,
        workspaceRoot: dir,
      }),
    /not registered/,
  );

  const cases = [
    [
      'disabled app',
      (config) => {
        config.applications.at(-1).enabled = false;
      },
      /disabled/,
    ],
    ['Family Quest', () => {}, /Family Quest remains fail-closed/],
    [
      'activation-gated app',
      (config) => {
        config.applications.at(-1).production.authorizationVariable =
          'MY_APP_AUTHORIZED';
      },
      /activation-gated/,
    ],
    [
      'production disabled',
      (config) => {
        config.applications.at(-1).production.enabled = false;
      },
      /production provisioning/,
    ],
    [
      'cleanup without preview',
      (config) => {
        config.applications.at(-1).preview.enabled = false;
      },
      /cannot enable cleanup while previews are disabled/,
    ],
    [
      'isolated previews',
      (config) => {
        config.applications.at(-1).credentials = 'isolated';
      },
      /shared credential profile/,
    ],
    [
      'preview disabled policy',
      (config) => {
        config.applications.at(-1).production.stagingEnvironmentPolicy =
          'Disabled';
      },
      /disables the SWA staging environment policy/,
    ],
  ];
  for (const [label, mutate, pattern] of cases) {
    const caseDir = writeSyntheticWorkspace(mutate);
    t.after(() => rmSync(caseDir, { recursive: true, force: true }));
    const caseOptions = onboardingOptions(caseDir);
    assert.throws(
      () =>
        buildOnboardingPlan({
          appName: label === 'Family Quest' ? 'family-quest' : 'my-app',
          options: caseOptions,
          workspaceRoot: caseDir,
        }),
      pattern,
      label,
    );
  }
});

test('preflight, what-if and apply orchestration separate read-only and mutation phases', async (t) => {
  const dir = withWorkspace(t);
  const preflightHarness = createFakeOnboardingAdapter();
  const preflight = await runOnboarding({
    options: liveOnboardingOptions(dir, ['--preflight']),
    adapter: preflightHarness.adapter,
  });
  assert.equal(preflight.status, 'ready');
  assert.equal(preflight.mode, 'preflight');
  assert.ok(preflight.actions.length > 0);
  assert.ok(preflight.reuse.length === 0);
  assert.ok(
    preflightHarness.calls.every((call) => !MUTATING_METHODS.has(call.method)),
  );
  assert.ok(
    !preflightHarness.calls.some((call) => call.method === 'runBicepWhatIf'),
  );

  const whatIfHarness = createFakeOnboardingAdapter();
  const whatIf = await runOnboarding({
    options: liveOnboardingOptions(dir, ['--what-if']),
    adapter: whatIfHarness.adapter,
  });
  assert.equal(whatIf.status, 'ready');
  assert.equal(whatIf.mode, 'what-if');
  assert.deepEqual(whatIf.whatIf, { changes: [] });
  assert.ok(
    whatIfHarness.calls.some((call) => call.method === 'runBicepWhatIf'),
  );
  assert.ok(
    whatIfHarness.calls.every((call) => !MUTATING_METHODS.has(call.method)),
  );

  const dryHarness = createFakeOnboardingAdapter();
  const dry = await runOnboarding({
    options: onboardingOptions(dir),
    adapter: dryHarness.adapter,
  });
  assert.equal(dry.status, 'planned');
  assert.equal(dryHarness.calls.length, 0);
});

test('apply creates resources, environments, identities, federations, RBAC and secrets exactly and reruns idempotently', async (t) => {
  const dir = withWorkspace(t);
  const { options, plan } = buildLivePlan(dir, [
    '--acknowledge-shared-token-risk',
    '--apply',
  ]);
  const harness = createFakeOnboardingAdapter();
  const { state, execution } = await prepareExecution({ plan, harness });
  assert.equal(execution.valid, true);
  assert.deepEqual(execution.conflicts, []);
  const countActions = (type) =>
    execution.actions.filter((action) => action.type === type).length;
  assert.equal(countActions('deploy_bicep'), 1);
  assert.equal(countActions('create_environment'), 3);
  assert.equal(countActions('create_branch_policy'), 3);
  assert.equal(countActions('create_app_registration'), 3);
  assert.equal(countActions('create_service_principal'), 3);
  assert.equal(countActions('create_federated_credential'), 3);
  assert.equal(countActions('create_role_definition'), 3);
  assert.equal(countActions('create_role_assignment'), 3);
  assert.equal(countActions('set_environment_secret'), 9);
  assert.equal(
    execution.actions.some((action) => action.type.includes('deploy_app')),
    false,
  );
  assert.equal(
    execution.actions.some((action) => action.environment?.includes('staging')),
    false,
  );
  assert.equal(
    JSON.stringify(execution.actions).includes('client-value'),
    false,
  );

  const result = await executeOnboarding({
    plan,
    execution,
    state,
    adapter: harness.adapter,
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.verification.valid, true);
  assert.equal(result.verification.remainingActions, 0);
  assert.equal(result.completed.length, execution.actions.length);
  assert.equal(harness.state.resourceGroup.name, 'my-app-swa-rg');
  assert.equal(harness.state.staticWebApp.skuName, 'Free');
  assert.equal(harness.state.staticWebApp.stagingEnvironmentPolicy, 'Enabled');
  assert.deepEqual(
    harness.state.environments.map((environment) => environment.name).sort(),
    ['my-app-cleanup', 'my-app-preview', 'my-app-production'],
  );
  for (const environment of harness.state.environments) {
    assert.deepEqual(harness.state.branchPolicies[environment.name], [
      { name: 'main', type: 'branch' },
    ]);
  }
  assert.equal(harness.state.appRegistrations.length, 3);
  assert.equal(harness.state.servicePrincipals.length, 3);
  assert.equal(
    harness.state.appRegistrations.some((entry) =>
      entry.displayName.includes('family-quest'),
    ),
    false,
  );
  for (const identity of plan.identities) {
    const registration = harness.state.appRegistrations.find(
      (entry) => entry.displayName === identity.identityName,
    );
    assert.ok(registration);
    const principal = harness.state.servicePrincipals.find(
      (entry) => entry.appId === registration.appId,
    );
    assert.ok(principal);
    const credentials =
      harness.state.federatedCredentials[registration.id] ?? [];
    assert.equal(credentials.length, 1);
    assert.deepEqual(credentials[0], {
      name: identity.federationCredentialName,
      issuer: identity.oidc.issuer,
      subject: identity.oidc.subject,
      audiences: [identity.oidc.audience],
    });
    const roleDef =
      harness.state.roleDefinitions[identity.rbac.roleDefinitionGuid];
    assert.ok(roleDef);
    assert.deepEqual(roleDef.actions, identity.rbac.actions);
    assert.deepEqual(roleDef.assignableScopes, [identity.rbac.assignableScope]);
    const assignments = harness.state.roleAssignments[principal.id] ?? [];
    assert.equal(assignments.length, 1);
    assert.equal(assignments[0].scope, identity.rbac.assignmentScope);
    assert.equal(
      assignments[0].roleDefinitionId,
      identity.rbac.roleDefinitionId,
    );
    assert.equal(
      harness.state.secretValues[identity.environment][
        identity.secretNames.clientId
      ],
      registration.appId,
    );
    assert.equal(
      harness.state.secretValues[identity.environment][
        identity.secretNames.tenantId
      ],
      TEST_TENANT,
    );
    assert.equal(
      harness.state.secretValues[identity.environment][
        identity.secretNames.subscriptionId
      ],
      TEST_SUBSCRIPTION,
    );
  }
  const mutatingCallsAfterFirst = harness.calls.filter((call) =>
    MUTATING_METHODS.has(call.method),
  ).length;
  assert.ok(mutatingCallsAfterFirst > 0);

  const rerun = await prepareExecution({ plan, harness });
  assert.equal(rerun.execution.valid, true);
  assert.equal(rerun.execution.actions.length, 0);
  assert.ok(rerun.execution.reuse.includes('resourceGroup:my-app-swa-rg'));
  assert.ok(
    rerun.execution.reuse.includes('staticWebApp:my-app-static-web-app'),
  );
  assert.ok(rerun.execution.reuse.includes('environment:my-app-preview'));
  const rerunResult = await executeOnboarding({
    plan,
    execution: rerun.execution,
    state: rerun.state,
    adapter: harness.adapter,
  });
  assert.equal(rerunResult.status, 'completed');
  assert.equal(rerunResult.completed.length, 0);
  assert.equal(
    harness.calls.filter((call) => MUTATING_METHODS.has(call.method)).length,
    mutatingCallsAfterFirst,
  );
  assert.equal(harness.state.appRegistrations.length, 3);
  assert.equal(harness.state.servicePrincipals.length, 3);
});

test('existing compatible resources and identities are reused without Bicep redeploy', async (t) => {
  const dir = withWorkspace(t);
  const { plan } = buildLivePlan(dir, [
    '--acknowledge-shared-token-risk',
    '--apply',
  ]);
  const first = createFakeOnboardingAdapter();
  const prepared = await prepareExecution({ plan, harness: first });
  await executeOnboarding({
    plan,
    execution: prepared.execution,
    state: prepared.state,
    adapter: first.adapter,
  });
  const seeded = createFakeOnboardingAdapter({
    resourceGroup: first.state.resourceGroup,
    staticWebApp: first.state.staticWebApp,
    environments: first.state.environments,
    branchPolicies: first.state.branchPolicies,
    environmentSecrets: first.state.environmentSecrets,
    appRegistrations: first.state.appRegistrations,
    servicePrincipals: first.state.servicePrincipals,
    federatedCredentials: first.state.federatedCredentials,
    roleDefinitions: first.state.roleDefinitions,
    roleAssignments: first.state.roleAssignments,
  });
  const step2 = await prepareExecution({ plan, harness: seeded });
  assert.equal(step2.execution.valid, true);
  assert.equal(step2.execution.actions.length, 0);
  assert.ok(step2.execution.reuse.includes('resourceGroup:my-app-swa-rg'));
  assert.ok(
    step2.execution.reuse.includes('staticWebApp:my-app-static-web-app'),
  );
  assert.ok(step2.execution.reuse.includes('identity:my-app-preview-deployer'));
  assert.ok(seeded.calls.every((call) => !MUTATING_METHODS.has(call.method)));
});

test('partial provisioning or secret failure resumes safely without duplicates', async (t) => {
  const dir = withWorkspace(t);
  const { plan } = buildLivePlan(dir, [
    '--acknowledge-shared-token-risk',
    '--apply',
  ]);
  const harness = createFakeOnboardingAdapter();
  harness.failNext('deployBicep');
  const first = await prepareExecution({ plan, harness });
  const failedBicep = await executeOnboarding({
    plan,
    execution: first.execution,
    state: first.state,
    adapter: harness.adapter,
  });
  assert.equal(failedBicep.status, 'failed');
  assert.equal(failedBicep.failedAction.type, 'deploy_bicep');
  assert.match(failedBicep.resumeCommand, /deployment:setup/);
  assert.equal(failedBicep.resumeCommand.includes('secret'), false);

  const retry = await prepareExecution({ plan, harness });
  assert.equal(retry.execution.valid, true);
  assert.ok(
    retry.execution.actions.some((action) => action.type === 'deploy_bicep'),
  );
  const bicepResumed = await executeOnboarding({
    plan,
    execution: retry.execution,
    state: retry.state,
    adapter: harness.adapter,
  });
  assert.equal(bicepResumed.status, 'completed');

  const midRun = createFakeOnboardingAdapter({
    resourceGroup: harness.state.resourceGroup,
    staticWebApp: harness.state.staticWebApp,
  });
  midRun.failNext('setEnvironmentSecret');
  const partialPrepared = await prepareExecution({ plan, harness: midRun });
  const partial = await executeOnboarding({
    plan,
    execution: partialPrepared.execution,
    state: partialPrepared.state,
    adapter: midRun.adapter,
  });
  assert.equal(partial.status, 'failed');
  assert.equal(partial.failedAction.type, 'set_environment_secret');
  assert.ok(
    partial.completed.some(
      (action) => action.type === 'create_app_registration',
    ),
  );
  assert.equal(midRun.state.appRegistrations.length, 1);
  assert.equal(
    midRun.state.environmentSecrets['my-app-cleanup']?.length ?? 0,
    0,
  );

  const resume = await prepareExecution({ plan, harness: midRun });
  assert.equal(resume.execution.valid, true);
  assert.ok(
    resume.execution.actions.some(
      (action) => action.type === 'set_environment_secret',
    ),
  );
  const resumed = await executeOnboarding({
    plan,
    execution: resume.execution,
    state: resume.state,
    adapter: midRun.adapter,
  });
  assert.equal(resumed.status, 'completed');
  assert.equal(midRun.state.appRegistrations.length, 3);
  assert.equal(midRun.state.servicePrincipals.length, 3);
  assert.equal(
    midRun.state.appRegistrations.filter(
      (entry) => entry.displayName === 'my-app-cleanup-deployer',
    ).length,
    1,
  );
  assert.equal(midRun.state.environmentSecrets['my-app-cleanup'].length, 3);
  assert.equal(midRun.state.environmentSecrets['my-app-preview'].length, 3);
  assert.equal(midRun.state.environmentSecrets['my-app-production'].length, 3);
});

test('conflicting resources, identities, RBAC, environments and secrets fail closed without mutations', async (t) => {
  const dir = withWorkspace(t);
  const { plan } = buildLivePlan(dir, [
    '--acknowledge-shared-token-risk',
    '--apply',
  ]);
  const resourceGroup = {
    id: `/subscriptions/${TEST_SUBSCRIPTION}/resourceGroups/my-app-swa-rg`,
    name: 'my-app-swa-rg',
    location: 'westeurope',
  };
  const compatibleSwa = {
    id: `/subscriptions/${TEST_SUBSCRIPTION}/resourceGroups/my-app-swa-rg/providers/Microsoft.Web/staticSites/my-app-static-web-app`,
    name: 'my-app-static-web-app',
    resourceGroup: 'my-app-swa-rg',
    skuName: 'Free',
    skuTier: 'Free',
    stagingEnvironmentPolicy: 'Enabled',
  };
  const cases = [
    {
      label: 'non-Free SKU',
      harness: createFakeOnboardingAdapter({
        resourceGroup,
        staticWebApp: {
          ...compatibleSwa,
          skuName: 'Standard',
          skuTier: 'Standard',
        },
      }),
      pattern: /non-Free SKU/,
    },
    {
      label: 'conflicting staging policy',
      harness: createFakeOnboardingAdapter({
        resourceGroup,
        staticWebApp: {
          ...compatibleSwa,
          stagingEnvironmentPolicy: 'Disabled',
        },
      }),
      pattern: /stagingEnvironmentPolicy/,
    },
    {
      label: 'resource group location conflict',
      harness: createFakeOnboardingAdapter({
        resourceGroup: { ...resourceGroup, location: 'other-region' },
      }),
      pattern: /location 'other-region' conflicts/,
    },
    {
      label: 'repository fallback secret',
      harness: createFakeOnboardingAdapter({
        repositorySecrets: ['AZURE_CLIENT_ID'],
      }),
      pattern: /Repository-level secret 'AZURE_CLIENT_ID'/,
    },
    {
      label: 'non-automatic cleanup environment',
      harness: createFakeOnboardingAdapter({
        environments: [
          {
            name: 'my-app-cleanup',
            protection_rules: [
              { type: 'required_reviewers', reviewers: [{ type: 'User' }] },
            ],
            deployment_branch_policy: null,
          },
        ],
      }),
      pattern: /must remain automatic/,
    },
    {
      label: 'cleanup wait timer',
      harness: createFakeOnboardingAdapter({
        environments: [
          {
            name: 'my-app-cleanup',
            protection_rules: [{ type: 'wait_timer', wait_timer: 10 }],
            deployment_branch_policy: null,
          },
        ],
      }),
      pattern: /wait timer/,
    },
    {
      label: 'custom branch policy excludes main',
      harness: createFakeOnboardingAdapter({
        environments: [
          {
            name: 'my-app-preview',
            protection_rules: [],
            deployment_branch_policy: { custom_branch_policies: true },
          },
        ],
        branchPolicies: {
          'my-app-preview': [{ name: 'release/*', type: 'branch' }],
        },
      }),
      pattern: /does not allow 'main'/,
    },
    {
      label: 'duplicate app registrations',
      harness: createFakeOnboardingAdapter({
        appRegistrations: [
          {
            id: 'obj-1',
            appId: 'client-1',
            displayName: 'my-app-cleanup-deployer',
          },
          {
            id: 'obj-2',
            appId: 'client-2',
            displayName: 'my-app-cleanup-deployer',
          },
        ],
      }),
      pattern: /Multiple Entra app registrations/,
    },
    {
      label: 'conflicting federated credential',
      harness: createFakeOnboardingAdapter({
        appRegistrations: [
          {
            id: 'obj-1',
            appId: 'client-1',
            displayName: 'my-app-cleanup-deployer',
          },
        ],
        federatedCredentials: {
          'obj-1': [
            {
              name: 'github-my-app-cleanup',
              issuer: 'https://token.actions.githubusercontent.com',
              subject: 'repo:other/repo:environment:my-app-cleanup',
              audiences: ['api://AzureADTokenExchange'],
            },
          ],
        },
      }),
      pattern: /conflicting federated credential|conflicts with the exact/,
    },
    {
      label: 'cross-resource RBAC assignment',
      harness: createFakeOnboardingAdapter({
        appRegistrations: [
          {
            id: 'obj-1',
            appId: 'client-1',
            displayName: 'my-app-cleanup-deployer',
          },
        ],
        servicePrincipals: [{ id: 'sp-1', appId: 'client-1' }],
        roleAssignments: {
          'sp-1': [
            {
              id: 'assign-1',
              principalId: 'sp-1',
              roleDefinitionId:
                '/subscriptions/sub-1/providers/Microsoft.Authorization/roleDefinitions/b24988ac-6180-42a0-ab88-20f7382dd24c',
              scope: `/subscriptions/${TEST_SUBSCRIPTION}`,
            },
          ],
        },
      }),
      pattern: /unexpected RBAC assignment/,
    },
    {
      label: 'broader role definition',
      harness: createFakeOnboardingAdapter({
        appRegistrations: [
          {
            id: 'obj-1',
            appId: 'client-1',
            displayName: 'my-app-cleanup-deployer',
          },
        ],
        servicePrincipals: [{ id: 'sp-1', appId: 'client-1' }],
        roleDefinitions: {
          [plan.identities.find((entry) => entry.operation === 'cleanup').rbac
            .roleDefinitionGuid]: {
            id: 'role-1',
            name: 'role-guid',
            displayName: 'my-app-cleanup-swa-deployer',
            isCustom: true,
            actions: ['Microsoft.Web/staticSites/*'],
            assignableScopes: [
              `/subscriptions/${TEST_SUBSCRIPTION}/resourceGroups/my-app-swa-rg`,
            ],
          },
        },
      }),
      pattern: /conflicts with least-privilege actions/,
    },
  ];
  for (const { label, harness, pattern } of cases) {
    const result = await runOnboarding({
      options: liveOnboardingOptions(dir, [
        '--acknowledge-shared-token-risk',
        '--apply',
      ]),
      adapter: harness.adapter,
    });
    assert.equal(result.status, 'conflict', label);
    assert.match(result.conflicts.join(' '), pattern, label);
    assert.equal(
      harness.calls.some((call) => MUTATING_METHODS.has(call.method)),
      false,
      `${label} must not mutate`,
    );
  }
});

test('protected environments, missing identity secrets and subscription mismatch conflict safely', async (t) => {
  const dir = withWorkspace(t, (config) => {
    const app = config.applications.at(-1);
    app.environment = { production: 'my-app-production' };
  });
  const { plan } = buildLivePlan(dir, [
    '--acknowledge-shared-token-risk',
    '--apply',
  ]);
  const protectedIdentity = plan.identities.find(
    (entry) => entry.operation === 'production',
  );
  assert.equal(protectedIdentity.protection, 'protected');
  const missingProtected = createFakeOnboardingAdapter();
  const missing = await runOnboarding({
    options: liveOnboardingOptions(dir, [
      '--acknowledge-shared-token-risk',
      '--apply',
    ]),
    adapter: missingProtected.adapter,
  });
  assert.equal(missing.status, 'conflict');
  assert.match(
    missing.conflicts.join(' '),
    /Protected environment 'my-app-production' must be created with owner-configured required reviewers/,
  );
  assert.equal(
    missingProtected.calls.some((call) => MUTATING_METHODS.has(call.method)),
    false,
  );

  const existingProtected = createFakeOnboardingAdapter({
    environments: [
      {
        name: 'my-app-production',
        protection_rules: [
          { type: 'required_reviewers', reviewers: [{ type: 'User' }] },
        ],
        deployment_branch_policy: null,
      },
    ],
  });
  const protectedPrepared = await prepareExecution({
    plan,
    harness: existingProtected,
  });
  assert.equal(protectedPrepared.execution.valid, true);
  assert.ok(
    protectedPrepared.execution.reuse.includes('environment:my-app-production'),
  );
  assert.equal(
    protectedPrepared.execution.actions.some(
      (action) =>
        action.type === 'create_environment' &&
        action.environment === 'my-app-production',
    ),
    false,
  );

  const secretConflictDir = withWorkspace(t);
  const { plan: secretPlan } = buildLivePlan(secretConflictDir, [
    '--acknowledge-shared-token-risk',
    '--apply',
  ]);
  const secretConflict = createFakeOnboardingAdapter({
    environments: [
      {
        name: 'my-app-cleanup',
        protection_rules: [],
        deployment_branch_policy: null,
      },
    ],
    environmentSecrets: {
      'my-app-cleanup': ['MY_APP_CLEANUP_AZURE_CLIENT_ID'],
    },
  });
  const secretResult = await runOnboarding({
    options: liveOnboardingOptions(secretConflictDir, [
      '--acknowledge-shared-token-risk',
      '--apply',
    ]),
    adapter: secretConflict.adapter,
  });
  assert.equal(secretResult.status, 'conflict');
  assert.match(
    secretResult.conflicts.join(' '),
    /Existing secret 'MY_APP_CLEANUP_AZURE_CLIENT_ID'.*conflicts with the missing identity/,
  );
  assert.equal(
    secretConflict.calls.some((call) => MUTATING_METHODS.has(call.method)),
    false,
  );

  const mismatchedAccountDir = withWorkspace(t);
  const mismatched = createFakeOnboardingAdapter({
    account: {
      subscriptionId: 'other-sub',
      tenantId: TEST_TENANT,
      name: 'Other',
    },
  });
  const mismatchResult = await runOnboarding({
    options: liveOnboardingOptions(mismatchedAccountDir, [
      '--acknowledge-shared-token-risk',
      '--apply',
    ]),
    adapter: mismatched.adapter,
  });
  assert.equal(mismatchResult.status, 'conflict');
  assert.match(
    mismatchResult.conflicts.join(' '),
    /does not match explicit target/,
  );
  assert.equal(
    mismatched.calls.some((call) => MUTATING_METHODS.has(call.method)),
    false,
  );
});

test('infrastructure bootstrap plan reuses canonical matrix for environments, identities, RBAC and secrets without app resources', (t) => {
  const dir = withBaseWorkspace(t);
  const options = parseOnboardingArgs([
    '--infrastructure',
    '--workspace-root',
    dir,
  ]);
  const plan = buildOnboardingPlan({
    appName: null,
    options,
    workspaceRoot: dir,
  });
  assert.equal(plan.kind, 'infrastructure-bootstrap');
  assert.equal(plan.mode, 'dry-run');
  assert.equal(plan.resources, null);
  assert.equal(plan.bicep, null);
  assert.equal(plan.application.scope, 'infrastructure');
  assert.deepEqual(
    plan.environments.map((environment) => environment.name),
    ['azure-what-if', 'azure-provisioning'],
  );
  assert.equal(plan.environments[0].protection, 'automatic');
  assert.equal(plan.environments[1].protection, 'protected');
  assert.equal(plan.environments[1].reviewerLogin, null);
  assert.deepEqual(
    plan.identities.map((identity) => identity.identityName),
    ['azure-what-if-deployer', 'azure-provisioning-deployer'],
  );
  const whatIf = plan.identities.find(
    (identity) => identity.operation === 'what-if',
  );
  const provisioning = plan.identities.find(
    (identity) => identity.operation === 'provisioning',
  );
  assert.equal(whatIf.secretNames.clientId, 'AZURE_WHAT_IF_AZURE_CLIENT_ID');
  assert.equal(
    provisioning.secretNames.clientId,
    'AZURE_PROVISIONING_AZURE_CLIENT_ID',
  );
  assert.equal(whatIf.permissions.validationLevel, 'ProviderNoRbac');
  assert.equal(whatIf.permissions.minimumAzureCliVersion, '2.76.0');
  assert.equal(whatIf.rbac.assignmentScope, '/subscriptions/<subscription>');
  assert.equal(
    provisioning.rbac.assignmentScope,
    '/subscriptions/<subscription>',
  );
  assert.equal(provisioning.providerPermissions.authorized, false);
  assert.equal(
    provisioning.providerPermissions.requiresSeparateAuthorization,
    true,
  );
  assert.deepEqual(
    provisioning.providerPermissions.scopes.map((scope) => scope.scope),
    [
      '/subscriptions/<subscription>/resourceGroups/blog-swa-rg',
      '/subscriptions/<subscription>/resourceGroups/bb-score-swa-rg',
      '/subscriptions/<subscription>/resourceGroups/bullet-journal-swa-rg',
      '/subscriptions/<subscription>/resourceGroups/peterjokumsen-dns-rg',
    ],
  );
  assert.equal(provisioning.additionalRbac, undefined);
  assert.equal(plan.sharedTokenRisk.required, false);
  assert.equal(plan.costGuardrails.staticWebAppCount, 0);
  assert.equal(plan.costGuardrails.resourceGroupCount, 0);
  assert.equal(plan.costGuardrails.paidTiersAllowed, false);
  assert.equal(plan.activation.productionActivated, false);
  assert.equal(validateOnboardingPlan(plan).valid, true);

  const applyOptions = parseOnboardingArgs([
    '--infrastructure',
    '--subscription',
    TEST_SUBSCRIPTION,
    '--repository',
    TEST_REPOSITORY,
    '--workspace-root',
    dir,
    '--provisioning-reviewer',
    'owner-login',
    '--authorize-provider-permissions',
    '--apply',
  ]);
  const applyPlan = buildOnboardingPlan({
    appName: null,
    options: applyOptions,
    workspaceRoot: dir,
  });
  assert.equal(applyPlan.mode, 'apply');
  assert.equal(applyPlan.environments[1].reviewerLogin, 'owner-login');
  assert.deepEqual(applyPlan.environments[1].reviewers, ['owner-login']);
  assert.equal(applyPlan.providerPermissions.authorized, true);
  assert.equal(applyPlan.identities[1].additionalRbac.length, 4);
  for (const binding of applyPlan.identities[1].additionalRbac) {
    assert.equal(binding.assignmentScope, binding.assignableScope);
    assert.match(binding.assignmentScope, /\/resourceGroups\//);
    assert.ok(
      binding.actions.every(
        (action) => !/\/(?:delete|listSecrets|roleAssignments)\//.test(action),
      ),
    );
  }
  assert.equal(validateOnboardingPlan(applyPlan).valid, true);
});

test('infrastructure bootstrap apply prepares environments, identities, RBAC and secrets with safe reruns', async (t) => {
  const dir = withBaseWorkspace(t);
  const options = parseOnboardingArgs([
    '--infrastructure',
    '--subscription',
    TEST_SUBSCRIPTION,
    '--repository',
    TEST_REPOSITORY,
    '--workspace-root',
    dir,
    '--provisioning-reviewer',
    'owner-login',
    '--apply',
  ]);
  const plan = buildOnboardingPlan({
    appName: null,
    options,
    workspaceRoot: dir,
  });
  validateOnboardingPlan(plan);
  const harness = createFakeOnboardingAdapter({
    users: { 'owner-login': 4321 },
  });
  const state = await collectOnboardingState({
    plan,
    adapter: harness.adapter,
  });
  const execution = createOnboardingExecution({ plan, state });
  assert.equal(execution.valid, true);
  const count = (type) =>
    execution.actions.filter((action) => action.type === type).length;
  assert.equal(count('deploy_bicep'), 0);
  assert.equal(count('create_environment'), 2);
  assert.equal(count('create_branch_policy'), 2);
  assert.equal(count('create_app_registration'), 2);
  assert.equal(count('create_service_principal'), 2);
  assert.equal(count('create_federated_credential'), 2);
  assert.equal(count('create_role_definition'), 2);
  assert.equal(count('create_role_assignment'), 2);
  assert.equal(count('set_environment_secret'), 6);
  assert.equal(
    harness.calls.some(
      (call) =>
        call.method === 'showResourceGroup' ||
        call.method === 'showStaticWebApp',
    ),
    false,
  );
  const result = await executeOnboarding({
    plan,
    execution,
    state,
    adapter: harness.adapter,
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.verification.valid, true);
  assert.deepEqual(
    harness.state.environments.map((environment) => environment.name).sort(),
    ['azure-provisioning', 'azure-what-if'],
  );
  const provisioningEnv = harness.state.environments.find(
    (environment) => environment.name === 'azure-provisioning',
  );
  assert.equal(provisioningEnv.protection_rules.length, 1);
  assert.equal(provisioningEnv.protection_rules[0].type, 'required_reviewers');
  assert.deepEqual(provisioningEnv.protection_rules[0].reviewers, [
    { type: 'User', id: 4321 },
  ]);
  for (const environment of harness.state.environments) {
    assert.deepEqual(harness.state.branchPolicies[environment.name], [
      { name: 'main', type: 'branch' },
    ]);
  }
  assert.equal(harness.state.appRegistrations.length, 2);
  assert.equal(harness.state.servicePrincipals.length, 2);
  assert.equal(
    Object.values(harness.state.federatedCredentials).flat().length,
    2,
  );
  assert.equal(Object.keys(harness.state.roleDefinitions).length, 2);
  assert.equal(Object.values(harness.state.roleAssignments).flat().length, 2);
  assert.equal(
    harness.state.secretValues['azure-what-if'].AZURE_WHAT_IF_AZURE_CLIENT_ID,
    harness.state.appRegistrations.find(
      (entry) => entry.displayName === 'azure-what-if-deployer',
    ).appId,
  );
  assert.equal(
    harness.state.secretValues['azure-provisioning']
      .AZURE_PROVISIONING_AZURE_TENANT_ID,
    TEST_TENANT,
  );
  assert.equal(
    harness.state.secretValues['azure-provisioning']
      .AZURE_PROVISIONING_AZURE_SUBSCRIPTION_ID,
    TEST_SUBSCRIPTION,
  );
  for (const assignment of Object.values(
    harness.state.roleAssignments,
  ).flat()) {
    assert.equal(assignment.scope, `/subscriptions/${TEST_SUBSCRIPTION}`);
  }

  const rerunState = await collectOnboardingState({
    plan,
    adapter: harness.adapter,
  });
  const rerunExecution = createOnboardingExecution({
    plan,
    state: rerunState,
  });
  assert.equal(rerunExecution.valid, true);
  assert.equal(rerunExecution.actions.length, 0);
  assert.equal(harness.state.appRegistrations.length, 2);
  assert.equal(harness.state.servicePrincipals.length, 2);
  assert.equal(Object.keys(harness.state.roleDefinitions).length, 2);
});

test('infrastructure bootstrap supports authorized provider scopes and partial recovery', async (t) => {
  const dir = withBaseWorkspace(t);
  const options = parseOnboardingArgs([
    '--infrastructure',
    '--subscription',
    TEST_SUBSCRIPTION,
    '--repository',
    TEST_REPOSITORY,
    '--workspace-root',
    dir,
    '--provisioning-reviewer',
    'owner-login',
    '--authorize-provider-permissions',
    '--apply',
  ]);
  const plan = buildOnboardingPlan({
    appName: null,
    options,
    workspaceRoot: dir,
  });
  validateOnboardingPlan(plan);
  const harness = createFakeOnboardingAdapter({
    users: { 'owner-login': 4321 },
  });
  harness.failNext('setEnvironmentSecret');
  const initialState = await collectOnboardingState({
    plan,
    adapter: harness.adapter,
  });
  const first = await executeOnboarding({
    plan,
    execution: createOnboardingExecution({
      plan,
      state: initialState,
    }),
    state: initialState,
    adapter: harness.adapter,
  });
  assert.equal(first.status, 'failed');
  assert.match(first.resumeCommand, /--infrastructure/);
  assert.equal(first.resumeCommand.includes('secret'), false);

  const retryState = await collectOnboardingState({
    plan,
    adapter: harness.adapter,
  });
  const retryExecution = createOnboardingExecution({
    plan,
    state: retryState,
  });
  assert.equal(retryExecution.valid, true);
  assert.ok(
    retryExecution.actions.some(
      (action) => action.type === 'set_environment_secret',
    ),
  );
  const completed = await executeOnboarding({
    plan,
    execution: retryExecution,
    state: retryState,
    adapter: harness.adapter,
  });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.verification.valid, true);
  assert.equal(harness.state.appRegistrations.length, 2);
  assert.equal(Object.keys(harness.state.roleDefinitions).length, 6);
  const provisioningPrincipal = harness.state.servicePrincipals.find(
    (entry) =>
      entry.appId ===
      harness.state.appRegistrations.find(
        (registration) =>
          registration.displayName === 'azure-provisioning-deployer',
      ).appId,
  );
  const assignments = harness.state.roleAssignments[provisioningPrincipal.id];
  assert.equal(assignments.length, 5);
  assert.equal(
    assignments.filter(
      (assignment) =>
        assignment.scope === `/subscriptions/${TEST_SUBSCRIPTION}`,
    ).length,
    1,
  );
  assert.equal(
    assignments.filter((assignment) =>
      assignment.scope.includes('/resourceGroups/'),
    ).length,
    4,
  );
  for (const binding of plan.identities[1].additionalRbac) {
    assert.ok(
      assignments.some(
        (assignment) =>
          assignment.scope === binding.assignmentScope &&
          assignment.roleDefinitionId === binding.roleDefinitionId,
      ),
    );
  }
});

test('infrastructure bootstrap preflight and what-if are read-only and skip Bicep analysis', async (t) => {
  const dir = withBaseWorkspace(t);
  const liveArgs = [
    '--infrastructure',
    '--subscription',
    TEST_SUBSCRIPTION,
    '--repository',
    TEST_REPOSITORY,
    '--workspace-root',
    dir,
    '--provisioning-reviewer',
    'owner-login',
  ];
  const harness = createFakeOnboardingAdapter({
    users: { 'owner-login': 4321 },
  });
  const preflight = await runOnboarding({
    options: parseOnboardingArgs([...liveArgs, '--preflight']),
    adapter: harness.adapter,
  });
  assert.equal(preflight.status, 'ready');
  assert.equal(preflight.plan.kind, 'infrastructure-bootstrap');
  assert.equal(preflight.plan.resources, null);
  assert.ok(preflight.actions.length > 0);
  assert.equal(
    harness.calls.some((call) => MUTATING_METHODS.has(call.method)),
    false,
  );

  const whatIf = await runOnboarding({
    options: parseOnboardingArgs([...liveArgs, '--what-if']),
    adapter: harness.adapter,
  });
  assert.equal(whatIf.status, 'ready');
  assert.equal(whatIf.whatIf.skipped, true);
  assert.match(whatIf.whatIf.reason, /infrastructure what-if workflow/);
  assert.equal(
    harness.calls.some(
      (call) =>
        MUTATING_METHODS.has(call.method) || call.method === 'runBicepWhatIf',
    ),
    false,
  );
  assert.throws(
    () =>
      validateOnboardingOptions(
        parseOnboardingArgs([
          '--infrastructure',
          '--app',
          'my-app',
          '--workspace-root',
          dir,
        ]),
      ),
    /cannot be combined with --app/,
  );
});

test('infrastructure bootstrap without reviewer refuses protected environment creation', async (t) => {
  const dir = withBaseWorkspace(t);
  const options = parseOnboardingArgs([
    '--infrastructure',
    '--subscription',
    TEST_SUBSCRIPTION,
    '--repository',
    TEST_REPOSITORY,
    '--workspace-root',
    dir,
    '--apply',
  ]);
  const plan = buildOnboardingPlan({
    appName: null,
    options,
    workspaceRoot: dir,
  });
  validateOnboardingPlan(plan);
  const harness = createFakeOnboardingAdapter();
  const state = await collectOnboardingState({
    plan,
    adapter: harness.adapter,
  });
  const execution = createOnboardingExecution({ plan, state });
  assert.equal(execution.valid, false);
  assert.match(
    execution.conflicts.join(' '),
    /Protected environment 'azure-provisioning' must be created/,
  );
  assert.equal(
    harness.calls.some((call) => MUTATING_METHODS.has(call.method)),
    false,
  );
});

test('Family Quest, activation variables and shared-token acknowledgment are denied before live reads', async (t) => {
  const dir = withWorkspace(t, (config) => {
    config.applications.at(-1).production.authorizationVariable =
      'MY_APP_DEPLOYMENT_AUTHORIZED';
  });
  const harness = createFakeOnboardingAdapter();
  await assert.rejects(
    () =>
      runOnboarding({
        options: liveOnboardingOptions(dir, [
          '--acknowledge-shared-token-risk',
          '--apply',
        ]),
        adapter: harness.adapter,
      }),
    /activation-gated/,
  );
  assert.equal(harness.calls.length, 0);

  const noAckDir = withWorkspace(t);
  const noAckHarness = createFakeOnboardingAdapter();
  await assert.rejects(
    () =>
      runOnboarding({
        options: liveOnboardingOptions(noAckDir, ['--apply']),
        adapter: noAckHarness.adapter,
      }),
    /acknowledge-shared-token-risk/,
  );
  assert.equal(noAckHarness.calls.length, 0);

  const fqDir = withWorkspace(t);
  const fqHarness = createFakeOnboardingAdapter();
  await assert.rejects(
    () =>
      runOnboarding({
        options: parseOnboardingArgs([
          '--app',
          'family-quest',
          '--workspace-root',
          fqDir,
        ]),
        adapter: fqHarness.adapter,
      }),
    /Family Quest remains fail-closed/,
  );
  assert.equal(fqHarness.calls.length, 0);
});
