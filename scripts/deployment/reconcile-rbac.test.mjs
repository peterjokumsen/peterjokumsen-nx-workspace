import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  applyRbacRemediation,
  createLiveRbacReconciliation,
  createRbacRemediationPlan,
  parseRbacReconcileArgs,
  PROVISIONING_APP_DISPLAY_NAME,
  validateRbacPlan,
  validateRbacReconcileOptions,
} from './reconcile-rbac.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const subscriptionId = '00000000-0000-0000-0000-000000000000';
const tenantId = '11111111-1111-1111-1111-111111111111';
const existingPreviewGuid = '22222222-2222-5222-8222-222222222222';
const existingCleanupGuid = '33333333-3333-5333-8333-333333333333';
const existingProductionGuid = '44444444-4444-5444-8444-444444444444';
const existingWhatIfGuid = '55555555-5555-5555-8555-555555555555';
const existingProvisioningGuid = '66666666-6666-5666-8666-666666666666';
const provisioningAppId = '77777777-7777-4777-8777-777777777777';
const provisioningObjectId = '88888888-8888-4888-8888-888888888888';
const provisioningPrincipalId = '99999999-9999-4999-8999-999999999999';
const existingAppAssignmentId =
  '/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Authorization/roleAssignments/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const existingAppPrincipalId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function planByName(plan) {
  return new Map(plan.roleDefinitions.map((role) => [role.roleName, role]));
}

function roleDefinitionId(guid) {
  return `/subscriptions/${subscriptionId}/providers/Microsoft.Authorization/roleDefinitions/${guid}`;
}

function swaScope(appName) {
  return `/subscriptions/${subscriptionId}/resourceGroups/${appName}-swa-rg/providers/Microsoft.Web/staticSites/${appName}-static-web-app`;
}

function createAzureState(overrides = {}) {
  const canonicalRoles = [
    {
      name: existingPreviewGuid,
      roleName: 'PJ Nx CD SWA preview v1',
      type: 'CustomRole',
      actions: [
        'Microsoft.Web/staticSites/builds/read',
        'Microsoft.Web/staticSites/listSecrets/action',
        'Microsoft.Web/staticSites/read',
      ],
      assignableScopes: [`/subscriptions/${subscriptionId}`],
    },
    {
      name: existingCleanupGuid,
      roleName: 'PJ Nx CD SWA cleanup v1',
      type: 'CustomRole',
      actions: [
        'Microsoft.Web/staticSites/builds/read',
        'Microsoft.Web/staticSites/read',
      ],
      assignableScopes: [`/subscriptions/${subscriptionId}`],
    },
    {
      name: existingProductionGuid,
      roleName: 'PJ Nx CD SWA production v1',
      type: 'CustomRole',
      actions: [
        'Microsoft.Web/staticSites/listSecrets/action',
        'Microsoft.Web/staticSites/read',
      ],
      assignableScopes: [`/subscriptions/${subscriptionId}`],
    },
    {
      name: existingWhatIfGuid,
      roleName: 'PJ Nx Infra what-if 00000000 v1',
      type: 'CustomRole',
      actions: [
        'Microsoft.Insights/components/read',
        'Microsoft.Network/dnsZones/CNAME/read',
        'Microsoft.Network/dnsZones/read',
        'Microsoft.OperationalInsights/workspaces/read',
        'Microsoft.Resources/deployments/read',
        'Microsoft.Resources/deployments/validate/action',
        'Microsoft.Resources/deployments/whatIf/action',
        'Microsoft.Resources/subscriptions/read',
        'Microsoft.Resources/subscriptions/resourceGroups/read',
        'Microsoft.Web/staticSites/read',
      ],
      assignableScopes: [`/subscriptions/${subscriptionId}`],
    },
    {
      name: existingProvisioningGuid,
      roleName: 'PJ Nx Infra provisioning 00000000 v1',
      type: 'CustomRole',
      actions: [
        'Microsoft.Resources/deployments/operations/read',
        'Microsoft.Resources/deployments/read',
        'Microsoft.Resources/deployments/validate/action',
        'Microsoft.Resources/deployments/whatIf/action',
        'Microsoft.Resources/deployments/write',
        'Microsoft.Resources/subscriptions/read',
        'Microsoft.Resources/subscriptions/resourceGroups/read',
        'Microsoft.Resources/subscriptions/resourceGroups/write',
      ],
      assignableScopes: [`/subscriptions/${subscriptionId}`],
    },
  ];
  return {
    account: {
      id: subscriptionId,
      tenantId,
      name: 'Test Subscription',
    },
    roles: canonicalRoles,
    apps: [
      {
        id: provisioningObjectId,
        appId: provisioningAppId,
        displayName: PROVISIONING_APP_DISPLAY_NAME,
      },
    ],
    servicePrincipals: [
      { id: provisioningPrincipalId, appId: provisioningAppId },
    ],
    assignments: [
      {
        id: existingAppAssignmentId,
        principalId: existingAppPrincipalId,
        roleDefinitionId: roleDefinitionId(existingPreviewGuid),
        scope: swaScope('blog'),
      },
    ],
    ...overrides,
  };
}

function createFakeAz(state) {
  const calls = [];
  let assignmentCounter = 0;
  const runAz = (args) => {
    calls.push([...args]);
    if (args[0] === 'account' && args[1] === 'show') {
      return JSON.stringify(state.account);
    }
    if (args[0] === 'role' && args[1] === 'definition' && args[2] === 'list') {
      return JSON.stringify(state.roles);
    }
    if (args[0] === 'ad' && args[1] === 'app' && args[2] === 'list') {
      return JSON.stringify(state.apps);
    }
    if (args[0] === 'ad' && args[1] === 'sp' && args[2] === 'list') {
      return JSON.stringify(state.servicePrincipals);
    }
    if (args[0] === 'role' && args[1] === 'assignment' && args[2] === 'list') {
      return JSON.stringify(state.assignments);
    }
    if (args[0] === 'rest') {
      assert.equal(args[args.indexOf('--method') + 1], 'PUT');
      const url = args[args.indexOf('--url') + 1];
      const guid = url.match(/\/roleDefinitions\/([^?]+)/)[1];
      const body = JSON.parse(args[args.indexOf('--body') + 1]);
      const role = {
        id: roleDefinitionId(guid),
        name: guid,
        roleName: body.properties.roleName,
        type: 'CustomRole',
        actions: body.properties.permissions[0].actions,
        assignableScopes: body.properties.assignableScopes,
      };
      const existingIndex = state.roles.findIndex(
        (entry) => entry.name.toLowerCase() === guid.toLowerCase(),
      );
      if (existingIndex === -1) {
        state.roles.push(role);
      } else {
        state.roles[existingIndex] = role;
      }
      return '';
    }
    if (
      args[0] === 'role' &&
      args[1] === 'assignment' &&
      args[2] === 'create'
    ) {
      assignmentCounter += 1;
      const created = {
        id: `/subscriptions/${subscriptionId}/providers/Microsoft.Authorization/roleAssignments/cccccccc-cccc-4ccc-8ccc-${String(assignmentCounter).padStart(12, '0')}`,
        principalId: args[args.indexOf('--assignee-object-id') + 1],
        roleDefinitionId: args[args.indexOf('--role') + 1],
        scope: args[args.indexOf('--scope') + 1],
      };
      state.assignments.push(created);
      return '';
    }
    throw new Error(`Unexpected az call: ${args.join(' ')}`);
  };
  return { runAz, calls };
}

function mutationCalls(calls) {
  return calls.filter(
    (args) =>
      args[0] === 'rest' ||
      (args[0] === 'role' && args[1] === 'assignment' && args[2] === 'create'),
  );
}

test('RBAC remediation plan matches canonical operations, excludes Family Quest and includes only supported actions', () => {
  const plan = createRbacRemediationPlan({
    subscriptionId,
    tenantId,
    workspaceRoot,
  });
  assert.equal(plan.tenantId, tenantId);
  assert.equal(plan.authorizeProviderPermissions, false);
  assert.deepEqual(plan.roleAssignments, []);
  assert.deepEqual(validateRbacPlan(plan), { valid: true });
  const roles = planByName(plan);
  assert.deepEqual(
    [...roles.keys()].sort(),
    [
      'PJ Nx CD SWA cleanup v1',
      'PJ Nx CD SWA preview v1',
      'PJ Nx CD SWA production v1',
      'PJ Nx Infra provisioning 00000000 v1',
      'PJ Nx Infra what-if 00000000 v1',
    ].sort(),
  );
  for (const name of ['PJ Nx CD SWA preview v1', 'PJ Nx CD SWA cleanup v1']) {
    assert.ok(
      roles
        .get(name)
        .actions.includes('Microsoft.Web/staticSites/builds/delete'),
    );
    assert.ok(
      roles
        .get(name)
        .actions.every(
          (action) =>
            !action.includes('operationResults') &&
            action.startsWith('Microsoft.Web/staticSites/'),
        ),
    );
  }
  for (const name of [
    'PJ Nx Infra provisioning 00000000 v1',
    'PJ Nx Infra what-if 00000000 v1',
  ]) {
    assert.ok(roles.get(name).actions.every((action) => !action.includes('*')));
    assert.ok(
      roles
        .get(name)
        .actions.every(
          (action) => !action.includes('Microsoft.Web/staticSites/config/read'),
        ),
    );
  }
  assert.ok(
    roles
      .get('PJ Nx Infra provisioning 00000000 v1')
      .actions.includes('Microsoft.Resources/deployments/operations/read'),
  );
  assert.deepEqual(roles.get('PJ Nx CD SWA production v1').actions, [
    'Microsoft.Web/staticSites/read',
    'Microsoft.Web/staticSites/listSecrets/action',
  ]);
});

test('provider role reconciliation requires explicit authorization and scopes app and DNS RGs', () => {
  const plan = createRbacRemediationPlan({
    subscriptionId,
    tenantId,
    workspaceRoot,
    authorizeProviderPermissions: true,
  });
  const providerRoles = plan.roleDefinitions.filter((role) =>
    role.roleName.startsWith('azure-provisioning-provider-'),
  );
  assert.deepEqual(
    providerRoles.map((role) => role.roleName).sort(),
    [
      'azure-provisioning-provider-bb-score',
      'azure-provisioning-provider-blog',
      'azure-provisioning-provider-bullet-journal',
      'azure-provisioning-provider-dns',
    ].sort(),
  );
  assert.ok(
    providerRoles.every((role) => !role.roleName.includes('family-quest')),
  );
  assert.ok(
    providerRoles.every(
      (role) =>
        role.kind === 'application-resource-group' ||
        role.kind === 'dns-resource-group',
    ),
  );
  const dns = providerRoles.find(
    (role) => role.roleName === 'azure-provisioning-provider-dns',
  );
  assert.equal(
    dns.scope,
    `/subscriptions/${subscriptionId}/resourceGroups/peterjokumsen-dns-rg`,
  );
  assert.ok(dns.actions.includes('Microsoft.Network/dnsZones/CNAME/write'));
  assert.ok(dns.actions.every((action) => !action.includes('*')));
  const app = providerRoles.find(
    (role) => role.roleName === 'azure-provisioning-provider-blog',
  );
  assert.equal(
    app.scope,
    `/subscriptions/${subscriptionId}/resourceGroups/blog-swa-rg`,
  );
  assert.ok(app.actions.includes('Microsoft.Web/staticSites/write'));
  assert.equal(plan.roleAssignments.length, 4);
  assert.ok(
    plan.roleAssignments.every(
      (assignment) =>
        assignment.assigneeDisplayName === PROVISIONING_APP_DISPLAY_NAME,
    ),
  );
});

test('RBAC plan validation rejects unsupported actions, duplicates and Family Quest or non-provider assignments', () => {
  const plan = createRbacRemediationPlan({
    subscriptionId,
    tenantId,
    workspaceRoot,
    authorizeProviderPermissions: true,
  });
  const unsupported = structuredClone(plan);
  unsupported.roleDefinitions[0].actions = [
    ...unsupported.roleDefinitions[0].actions.slice(0, -1),
    'Microsoft.Web/staticSites/config/read',
  ];
  assert.throws(
    () => validateRbacPlan(unsupported),
    /unsupported Azure RBAC action 'Microsoft\.Web\/staticSites\/config\/read'/,
  );

  const duplicateRole = structuredClone(plan);
  duplicateRole.roleDefinitions.push({
    ...duplicateRole.roleDefinitions[0],
    deterministicGuid: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  });
  assert.throws(
    () => validateRbacPlan(duplicateRole),
    /Duplicate role definition/,
  );

  const duplicateGuid = structuredClone(plan);
  duplicateGuid.roleDefinitions[1].deterministicGuid =
    duplicateGuid.roleDefinitions[0].deterministicGuid;
  assert.throws(
    () => validateRbacPlan(duplicateGuid),
    /Duplicate deterministic role definition id/,
  );

  const familyQuest = structuredClone(plan);
  familyQuest.roleDefinitions.find(
    (role) => role.roleName === 'azure-provisioning-provider-blog',
  ).scope =
    `/subscriptions/${subscriptionId}/resourceGroups/family-quest-swa-rg`;
  assert.throws(() => validateRbacPlan(familyQuest), /Family Quest/);

  const nonProviderAssignment = structuredClone(plan);
  nonProviderAssignment.roleAssignments.push({
    roleName: 'PJ Nx CD SWA preview v1',
    scope: `/subscriptions/${subscriptionId}`,
    assigneeDisplayName: PROVISIONING_APP_DISPLAY_NAME,
  });
  assert.throws(
    () => validateRbacPlan(nonProviderAssignment),
    /explicitly authorized provider role/,
  );

  const duplicateAssignment = structuredClone(plan);
  duplicateAssignment.roleAssignments.push({
    ...duplicateAssignment.roleAssignments[0],
  });
  assert.throws(
    () => validateRbacPlan(duplicateAssignment),
    /Duplicate RBAC assignment/,
  );

  const otherAssignee = structuredClone(plan);
  otherAssignee.roleAssignments[0].assigneeDisplayName =
    'existing-deployment-identity';
  assert.throws(
    () => validateRbacPlan(otherAssignee),
    /must target provisioning identity/,
  );
});

test('read-only live reconciliation shows exact changes and affected assignments without mutation', () => {
  const state = createAzureState();
  const { runAz, calls } = createFakeAz(state);
  const plan = createRbacRemediationPlan({
    subscriptionId,
    tenantId,
    workspaceRoot,
    authorizeProviderPermissions: true,
  });
  const live = createLiveRbacReconciliation({ plan, runAz });
  assert.deepEqual(mutationCalls(calls), []);
  assert.equal(live.mode, 'live-reconcile');
  assert.equal(live.status, 'ready');
  assert.equal(live.account.subscriptionId, subscriptionId);
  assert.equal(live.account.tenantId, tenantId);
  const preview = live.roleChanges.find(
    (change) => change.roleName === 'PJ Nx CD SWA preview v1',
  );
  assert.equal(preview.operation, 'update');
  assert.equal(preview.roleDefinitionGuid, existingPreviewGuid);
  assert.ok(
    preview.actions.includes('Microsoft.Web/staticSites/builds/delete'),
  );
  assert.ok(
    !preview.currentActions.includes('Microsoft.Web/staticSites/builds/delete'),
  );
  const production = live.roleChanges.find(
    (change) => change.roleName === 'PJ Nx CD SWA production v1',
  );
  assert.equal(production.operation, 'no-op');
  const provider = live.roleChanges.find(
    (change) => change.roleName === 'azure-provisioning-provider-blog',
  );
  assert.equal(provider.operation, 'create');
  assert.match(provider.roleDefinitionGuid, /^[0-9a-f-]{36}$/);
  assert.equal(live.assignmentChanges.length, 4);
  assert.ok(
    live.assignmentChanges.every(
      (change) =>
        change.operation === 'create' &&
        change.principalId === provisioningPrincipalId &&
        change.assigneeDisplayName === PROVISIONING_APP_DISPLAY_NAME &&
        change.roleDefinitionId.includes(change.roleDefinitionGuid),
    ),
  );
  assert.deepEqual(live.affectedAssignments, [
    {
      roleName: 'PJ Nx CD SWA preview v1',
      roleDefinitionId: roleDefinitionId(existingPreviewGuid),
      roleDefinitionGuid: existingPreviewGuid,
      assignmentId: existingAppAssignmentId,
      principalId: existingAppPrincipalId,
      scope: swaScope('blog'),
    },
  ]);
  assert.equal(
    live.changes.filter((change) => change.type === 'role-assignment').length,
    4,
  );
});

test('live reconciliation and apply reject tenant or subscription mismatch before any mutation', () => {
  for (const [label, accountPatch, pattern] of [
    ['tenant', { tenantId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }, /tenant/],
    [
      'subscription',
      { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' },
      /subscription/,
    ],
  ]) {
    const state = createAzureState({
      account: { ...createAzureState().account, ...accountPatch },
    });
    const { runAz, calls } = createFakeAz(state);
    const plan = createRbacRemediationPlan({
      subscriptionId,
      tenantId,
      workspaceRoot,
      authorizeProviderPermissions: true,
    });
    assert.throws(
      () => createLiveRbacReconciliation({ plan, runAz }),
      pattern,
      label,
    );
    assert.deepEqual(
      calls.map((args) => args.slice(0, 2)),
      [['account', 'show']],
    );
    calls.length = 0;
    assert.throws(
      () => applyRbacRemediation({ plan, runAz }),
      pattern,
      `${label} apply`,
    );
    assert.deepEqual(mutationCalls(calls), []);
  }
});

test('live reconciliation rejects duplicate roles, identities and unrelated role collisions without mutation', () => {
  const plan = createRbacRemediationPlan({
    subscriptionId,
    tenantId,
    workspaceRoot,
    authorizeProviderPermissions: true,
  });
  const cases = [
    [
      'duplicate role definitions',
      (state) => {
        state.roles.push({
          ...state.roles[0],
          name: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        });
      },
      /Duplicate custom role definitions/,
    ],
    [
      'unrelated deterministic role id',
      (state) => {
        state.roles.push({
          name: plan.roleDefinitions[0].deterministicGuid,
          roleName: 'Unrelated Existing Role',
          type: 'CustomRole',
          actions: ['Microsoft.Web/staticSites/read'],
          assignableScopes: [`/subscriptions/${subscriptionId}`],
        });
      },
      /unrelated role 'Unrelated Existing Role'/,
    ],
    [
      'unrelated assignable scope',
      (state) => {
        state.roles[0].assignableScopes.push(
          `/subscriptions/${subscriptionId}/resourceGroups/other-rg`,
        );
      },
      /assignable scopes/,
    ],
    [
      'built-in role collision',
      (state) => {
        state.roles[0].type = 'BuiltInRole';
      },
      /not a custom role/,
    ],
    [
      'duplicate app registrations',
      (state) => {
        state.apps.push({
          id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          appId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
          displayName: PROVISIONING_APP_DISPLAY_NAME,
        });
      },
      /Multiple Entra app registrations/,
    ],
    [
      'duplicate service principals',
      (state) => {
        state.servicePrincipals.push({
          id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          appId: provisioningAppId,
        });
      },
      /Multiple service principals/,
    ],
  ];
  for (const [label, mutate, pattern] of cases) {
    const state = createAzureState();
    mutate(state);
    const { runAz, calls } = createFakeAz(state);
    assert.throws(
      () => createLiveRbacReconciliation({ plan, runAz }),
      pattern,
      label,
    );
    assert.deepEqual(mutationCalls(calls), [], label);
  }
});

test('live reconciliation rejects role updates that would affect Family Quest assignments', () => {
  const state = createAzureState();
  state.assignments.push({
    id: '/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Authorization/roleAssignments/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    principalId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    roleDefinitionId: roleDefinitionId(existingPreviewGuid),
    scope: `/subscriptions/${subscriptionId}/resourceGroups/family-quest-swa-rg/providers/Microsoft.Web/staticSites/family-quest-static-web-app`,
  });
  const { runAz, calls } = createFakeAz(state);
  const plan = createRbacRemediationPlan({
    subscriptionId,
    tenantId,
    workspaceRoot,
  });
  assert.throws(
    () => createLiveRbacReconciliation({ plan, runAz }),
    /Family Quest/,
  );
  assert.deepEqual(mutationCalls(calls), []);
});

test('apply validates the complete live plan before any mutation', () => {
  const plan = createRbacRemediationPlan({
    subscriptionId,
    tenantId,
    workspaceRoot,
    authorizeProviderPermissions: true,
  });
  const providerBlog = plan.roleDefinitions.find(
    (role) => role.roleName === 'azure-provisioning-provider-blog',
  );
  const state = createAzureState();
  state.assignments.push(
    {
      id: '/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Authorization/roleAssignments/dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      principalId: provisioningPrincipalId,
      roleDefinitionId: roleDefinitionId(providerBlog.deterministicGuid),
      scope: providerBlog.scope,
    },
    {
      id: '/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Authorization/roleAssignments/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      principalId: provisioningPrincipalId,
      roleDefinitionId: roleDefinitionId(providerBlog.deterministicGuid),
      scope: providerBlog.scope,
    },
  );
  const { runAz, calls } = createFakeAz(state);
  assert.throws(() => applyRbacRemediation({ plan, runAz }), /Duplicate/);
  assert.deepEqual(mutationCalls(calls), []);

  const validState = createAzureState();
  const validFake = createFakeAz(validState);
  const live = createLiveRbacReconciliation({ plan, runAz: validFake.runAz });
  const callsBeforeInvalidApply = validFake.calls.length;
  const invalidLive = structuredClone(live);
  invalidLive.roleChanges[0].actions = ['Microsoft.Web/staticSites/read'];
  assert.throws(
    () =>
      applyRbacRemediation({
        plan,
        reconciliation: invalidLive,
        runAz: validFake.runAz,
      }),
    /does not match the canonical plan/,
  );
  assert.equal(validFake.calls.length, callsBeforeInvalidApply);
  assert.deepEqual(mutationCalls(validFake.calls), []);
});

test('RBAC remediation apply is idempotent, uses immutable ids and preserves unrelated roles and assignments', () => {
  const state = createAzureState();
  const unrelatedGuid = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  state.roles.push({
    name: unrelatedGuid,
    roleName: 'Unrelated Custom Role',
    type: 'CustomRole',
    actions: ['Microsoft.Web/staticSites/read'],
    assignableScopes: [`/subscriptions/${subscriptionId}`],
  });
  const { runAz, calls } = createFakeAz(state);
  const plan = createRbacRemediationPlan({
    subscriptionId,
    tenantId,
    workspaceRoot,
    authorizeProviderPermissions: true,
  });
  const first = applyRbacRemediation({ plan, runAz });
  assert.equal(first.status, 'applied');
  assert.equal(first.mode, 'apply');
  assert.equal(
    first.applied.filter((entry) => entry.type === 'role-assignment-created')
      .length,
    4,
  );
  assert.equal(
    first.applied.filter((entry) => entry.type === 'role-definition-upserted')
      .length,
    6,
  );
  assert.equal(
    first.applied.filter((entry) => entry.type === 'role-definition-unchanged')
      .length,
    3,
  );
  const restCalls = calls.filter((args) => args[0] === 'rest');
  assert.equal(restCalls.length, 6);
  assert.ok(
    restCalls.some((args) =>
      args[args.indexOf('--url') + 1].includes(existingPreviewGuid),
    ),
  );
  assert.ok(
    !restCalls.some((args) =>
      args[args.indexOf('--url') + 1].includes(unrelatedGuid),
    ),
  );
  const assignmentCreates = calls.filter(
    (args) =>
      args[0] === 'role' && args[1] === 'assignment' && args[2] === 'create',
  );
  assert.equal(assignmentCreates.length, 4);
  for (const args of assignmentCreates) {
    assert.match(
      args[args.indexOf('--role') + 1],
      /^\/subscriptions\/[^/]+\/providers\/Microsoft\.Authorization\/roleDefinitions\/[0-9a-f-]{36}$/,
    );
  }
  assert.equal(
    state.assignments.some(
      (assignment) => assignment.id === existingAppAssignmentId,
    ),
    true,
  );
  assert.equal(
    state.roles.find((role) => role.name === unrelatedGuid).roleName,
    'Unrelated Custom Role',
  );

  const callsAfterFirst = calls.length;
  const second = applyRbacRemediation({ plan, runAz });
  assert.equal(
    second.applied.filter((entry) => entry.type === 'role-assignment-created')
      .length,
    0,
  );
  assert.equal(
    second.applied.filter((entry) => entry.type === 'role-assignment-present')
      .length,
    4,
  );
  assert.equal(
    second.applied.filter((entry) => entry.type === 'role-definition-upserted')
      .length,
    0,
  );
  assert.deepEqual(mutationCalls(calls.slice(callsAfterFirst)), []);
});

test('RBAC CLI parser and option validation reject unsafe combinations and require tenant for live modes', () => {
  const parsed = parseRbacReconcileArgs([
    '--subscription',
    subscriptionId,
    '--tenant',
    tenantId,
    '--authorize-provider-permissions',
    '--live',
  ]);
  assert.equal(parsed.subscription, subscriptionId);
  assert.equal(parsed.tenant, tenantId);
  assert.equal(parsed.authorizeProviderPermissions, true);
  assert.equal(parsed.live, true);
  assert.equal(validateRbacReconcileOptions(parsed).mode, 'live-reconcile');
  assert.throws(
    () => parseRbacReconcileArgs(['--unknown', 'value']),
    /Unknown option/,
  );
  assert.throws(
    () =>
      parseRbacReconcileArgs([
        '--subscription',
        subscriptionId,
        '--subscription',
        subscriptionId,
      ]),
    /Duplicate option/,
  );
  assert.equal(parseRbacReconcileArgs(['--help']).help, true);
  const withSeparator = parseRbacReconcileArgs([
    '--',
    '--subscription',
    subscriptionId,
    '--tenant',
    tenantId,
    '--apply',
  ]);
  assert.equal(withSeparator.tenant, tenantId);
  assert.equal(withSeparator.apply, true);
  assert.equal(validateRbacReconcileOptions(withSeparator).mode, 'apply');
  assert.throws(
    () =>
      validateRbacReconcileOptions({
        ...parsed,
        apply: true,
      }),
    /cannot be combined/,
  );
  assert.throws(
    () =>
      validateRbacReconcileOptions({
        ...parsed,
        tenant: null,
      }),
    /--tenant <id> is required/,
  );
  assert.throws(
    () =>
      validateRbacReconcileOptions({
        ...withSeparator,
        tenant: null,
      }),
    /--tenant <id> is required/,
  );
});
