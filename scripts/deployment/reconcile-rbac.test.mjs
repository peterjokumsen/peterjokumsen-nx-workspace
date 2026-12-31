import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadDeploymentConfig } from './config.mjs';
import { validateIdentityMatrix } from './identities.mjs';
import {
  deterministicGuid,
  FAMILY_QUEST_APP,
  INFRASTRUCTURE_DNS_RESOURCE_GROUP,
} from './onboarding-plan.mjs';
import {
  applyRbacRemediation,
  computeRbacPlanFingerprint,
  createLiveRbacReconciliation,
  createRbacRemediationPlan,
  MANAGED_ROLE_DESCRIPTION,
  parseRbacReconcileArgs,
  PROVISIONING_APP_DISPLAY_NAME,
  validateRbacPlan,
  validateRbacReconcileOptions,
  validateRbacReconciliation,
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

const config = loadDeploymentConfig(workspaceRoot);
const matrix = validateIdentityMatrix(config);
const identityFixtures = buildIdentityFixtures();

function buildIdentityFixtures() {
  const byEnvironment = {};
  const apps = [];
  const servicePrincipals = [];
  const federatedCredentials = {};
  for (const entry of matrix) {
    const provisioning = entry.identityName === PROVISIONING_APP_DISPLAY_NAME;
    const appObjectId = provisioning
      ? provisioningObjectId
      : deterministicGuid(`test:app-object:${entry.environment}`);
    const appId = provisioning
      ? provisioningAppId
      : deterministicGuid(`test:app-id:${entry.environment}`);
    const principalId = provisioning
      ? provisioningPrincipalId
      : deterministicGuid(`test:principal:${entry.environment}`);
    apps.push({
      id: appObjectId,
      appId,
      displayName: entry.identityName,
    });
    servicePrincipals.push({
      id: principalId,
      appId,
      displayName: entry.identityName,
    });
    federatedCredentials[appObjectId] = [
      {
        name: 'github-environment',
        issuer: entry.issuer,
        subject: entry.oidcSubject,
        audiences: [entry.audience],
      },
    ];
    byEnvironment[entry.environment] = {
      environment: entry.environment,
      identityName: entry.identityName,
      appObjectId,
      appId,
      principalId,
    };
  }
  return { byEnvironment, apps, servicePrincipals, federatedCredentials };
}

function identityFor(environment) {
  const identity = identityFixtures.byEnvironment[environment];
  assert.ok(identity, `Missing fixture identity for '${environment}'.`);
  return identity;
}

function canonicalPlan(extra = {}) {
  return createRbacRemediationPlan({
    subscriptionId,
    tenantId,
    workspaceRoot,
    authorizeProviderPermissions: true,
    ...extra,
  });
}

const existingRoleIds = Object.freeze({
  'PJ Nx CD SWA preview v1': existingPreviewGuid,
  'PJ Nx CD SWA cleanup v1': existingCleanupGuid,
  'PJ Nx CD SWA production v1': existingProductionGuid,
  'PJ Nx Infra what-if 00000000 v1': existingWhatIfGuid,
  'PJ Nx Infra provisioning 00000000 v1': existingProvisioningGuid,
});

function roleDefinition({
  name,
  roleName,
  description = MANAGED_ROLE_DESCRIPTION,
  actions,
  permissions,
  assignableScopes = [`/subscriptions/${subscriptionId}`],
  roleType = 'CustomRole',
  type = 'Microsoft.Authorization/roleDefinitions',
}) {
  return {
    id: `/subscriptions/${subscriptionId}/providers/Microsoft.Authorization/roleDefinitions/${name}`,
    name,
    roleName,
    roleType,
    type,
    description,
    assignableScopes,
    permissions: permissions ?? [
      {
        actions,
        notActions: [],
        dataActions: [],
        notDataActions: [],
        condition: null,
        conditionVersion: null,
      },
    ],
  };
}

function assignmentId(scope, seed) {
  return `${scope}/providers/Microsoft.Authorization/roleAssignments/${deterministicGuid(seed)}`;
}

function roleDefinitionId(guid) {
  return `/subscriptions/${subscriptionId}/providers/Microsoft.Authorization/roleDefinitions/${guid}`;
}

function defaultAssignments(roles) {
  const assignments = [];
  const ghRoleName = (operation) => `PJ Nx CD SWA ${operation} v1`;
  const infraRoleName = (operation) => `PJ Nx Infra ${operation} 00000000 v1`;
  for (const entry of matrix) {
    const identity = identityFor(entry.environment);
    let roleName;
    let scope;
    if (entry.app === 'infrastructure') {
      roleName = infraRoleName(entry.operation);
      scope = `/subscriptions/${subscriptionId}`;
    } else if (
      entry.operation === 'preview' ||
      entry.operation === 'cleanup' ||
      entry.operation === 'production'
    ) {
      roleName = ghRoleName(entry.operation);
      scope = `/subscriptions/${subscriptionId}/resourceGroups/${entry.resource.resourceGroup}/providers/Microsoft.Web/staticSites/${entry.resource.swaName}`;
    } else {
      continue;
    }
    const role = roles.find((entry) => entry.roleName === roleName);
    assignments.push({
      id: assignmentId(scope, `test:assignment:${entry.environment}`),
      principalId: identity.principalId,
      roleDefinitionId: roleDefinitionId(role.name),
      roleDefinitionName: role.roleName,
      scope,
    });
  }
  for (const assignment of canonicalPlan().roleAssignments) {
    const role = roles.find((entry) => entry.roleName === assignment.roleName);
    assignments.push({
      id: assignmentId(
        assignment.scope,
        `test:provider-assignment:${assignment.roleName}`,
      ),
      principalId: provisioningPrincipalId,
      roleDefinitionId: roleDefinitionId(role.name),
      roleDefinitionName: role.roleName,
      scope: assignment.scope,
    });
  }
  return assignments;
}

function createAzureState(overrides = {}) {
  const plan = canonicalPlan();
  const roles = plan.roleDefinitions.map((role) =>
    roleDefinition({
      name: existingRoleIds[role.roleName] ?? role.deterministicGuid,
      roleName: role.roleName,
      description: role.description,
      actions: [...role.actions],
      assignableScopes: [role.scope],
    }),
  );
  return {
    account: {
      id: subscriptionId,
      tenantId,
      name: 'Personal Projects',
    },
    roles,
    apps: structuredClone(identityFixtures.apps),
    servicePrincipals: structuredClone(identityFixtures.servicePrincipals),
    federatedCredentials: structuredClone(
      identityFixtures.federatedCredentials,
    ),
    assignments: defaultAssignments(roles),
    ...overrides,
  };
}

function stateWithoutProviderRoles() {
  const state = createAzureState();
  state.roles = state.roles.filter(
    (role) => !role.roleName.startsWith('azure-provisioning-provider-'),
  );
  const providerScopes = new Set(
    canonicalPlan().roleAssignments.map((assignment) => assignment.scope),
  );
  state.assignments = state.assignments.filter(
    (assignment) => !providerScopes.has(assignment.scope),
  );
  return state;
}

function roleNamed(state, roleName) {
  const role = state.roles.find((entry) => entry.roleName === roleName);
  assert.ok(role, `Missing role fixture '${roleName}'.`);
  return role;
}

function argValue(args, flag) {
  const index = args.indexOf(flag);
  assert.notEqual(
    index,
    -1,
    `Missing Azure CLI argument '${flag}' in ${args.join(' ')}`,
  );
  return args[index + 1];
}

function createFakeAz(state) {
  const calls = [];
  let createdAssignments = 0;
  const runAz = (args) => {
    calls.push([...args]);
    if (args[0] === 'account' && args[1] === 'show') {
      if (args.includes('--subscription')) {
        assert.equal(argValue(args, '--subscription'), subscriptionId);
      }
      assert.equal(argValue(args, '--output'), 'json');
      return JSON.stringify(state.account);
    }
    if (args[0] === 'role' && args[1] === 'definition' && args[2] === 'list') {
      assert.equal(argValue(args, '--custom-role-only'), 'true');
      assert.equal(args.includes('--custom-role'), false);
      assert.equal(argValue(args, '--subscription'), subscriptionId);
      assert.equal(argValue(args, '--output'), 'json');
      return JSON.stringify(state.roles);
    }
    if (args[0] === 'ad' && args[1] === 'app' && args[2] === 'list') {
      const displayName = argValue(args, '--display-name');
      return JSON.stringify(
        state.apps.filter((app) => app?.displayName === displayName),
      );
    }
    if (args[0] === 'ad' && args[1] === 'sp' && args[2] === 'list') {
      const filter = argValue(args, '--filter');
      const match = /^appId eq '([^']+)'$/.exec(filter);
      assert.ok(match, `Unexpected service principal filter '${filter}'.`);
      return JSON.stringify(
        state.servicePrincipals.filter(
          (principal) =>
            String(principal?.appId ?? '').toLowerCase() ===
            match[1].toLowerCase(),
        ),
      );
    }
    if (
      args[0] === 'ad' &&
      args[1] === 'app' &&
      args[2] === 'federated-credential' &&
      args[3] === 'list'
    ) {
      const id = argValue(args, '--id');
      return JSON.stringify(state.federatedCredentials[id] ?? []);
    }
    if (args[0] === 'role' && args[1] === 'assignment' && args[2] === 'list') {
      assert.equal(args.includes('--all'), true);
      assert.equal(args.includes('--include-inherited'), true);
      assert.equal(argValue(args, '--subscription'), subscriptionId);
      assert.equal(argValue(args, '--output'), 'json');
      return JSON.stringify(state.assignments);
    }
    if (args[0] === 'rest') {
      assert.equal(argValue(args, '--method'), 'PUT');
      const url = argValue(args, '--url');
      const match =
        /^https:\/\/management\.azure\.com\/subscriptions\/[^/]+\/providers\/Microsoft\.Authorization\/roleDefinitions\/([^?]+)\?api-version=2022-04-01$/.exec(
          url,
        );
      assert.ok(match, `Unexpected role definition PUT URL '${url}'.`);
      const guid = match[1];
      const body = JSON.parse(argValue(args, '--body'));
      assert.equal(body.properties.type, 'CustomRole');
      const rolesPermissions = body.properties.permissions;
      assert.equal(Array.isArray(rolesPermissions), true);
      const existingIndex = state.roles.findIndex(
        (entry) =>
          String(entry?.name ?? '').toLowerCase() === guid.toLowerCase(),
      );
      const updated = roleDefinition({
        name: guid,
        roleName: body.properties.roleName,
        description: body.properties.description,
        permissions: rolesPermissions,
        assignableScopes: body.properties.assignableScopes,
      });
      if (existingIndex === -1) {
        state.roles.push(updated);
      } else {
        state.roles[existingIndex] = updated;
      }
      return '';
    }
    if (
      args[0] === 'role' &&
      args[1] === 'assignment' &&
      args[2] === 'create'
    ) {
      const principalId = argValue(args, '--assignee-object-id');
      assert.equal(
        argValue(args, '--assignee-principal-type'),
        'ServicePrincipal',
      );
      const roleId = argValue(args, '--role');
      const scope = argValue(args, '--scope');
      assert.equal(argValue(args, '--subscription'), subscriptionId);
      assert.match(
        roleId,
        /^\/subscriptions\/[^/]+\/providers\/Microsoft\.Authorization\/roleDefinitions\/[0-9a-f-]{36}$/,
      );
      createdAssignments += 1;
      const created = {
        id: assignmentId(scope, `created:${createdAssignments}`),
        principalId,
        roleDefinitionId: roleId,
        scope,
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

function liveFor(state, plan = canonicalPlan()) {
  const fake = createFakeAz(state);
  const live = createLiveRbacReconciliation({
    plan,
    runAz: fake.runAz,
    workspaceRoot,
  });
  return { live, ...fake };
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
  const roles = new Map(
    plan.roleDefinitions.map((role) => [role.roleName, role]),
  );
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
  assert.ok(
    plan.roleDefinitions.every(
      (role) => role.description === MANAGED_ROLE_DESCRIPTION,
    ),
  );
});

test('provider role reconciliation requires explicit authorization and scopes app and DNS RGs', () => {
  const plan = canonicalPlan();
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
    providerRoles.every((role) => !role.roleName.includes(FAMILY_QUEST_APP)),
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
    `/subscriptions/${subscriptionId}/resourceGroups/${INFRASTRUCTURE_DNS_RESOURCE_GROUP}`,
  );
  assert.equal(
    dns.description,
    `Scoped provisioning provider writes for ${dns.scope}`,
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

test('RBAC plan validation rejects unsupported actions, duplicates, Family Quest, unmanaged descriptions and unauthorized assignments', () => {
  const plan = canonicalPlan();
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

  const unmanagedDescription = structuredClone(plan);
  unmanagedDescription.roleDefinitions[0].description = 'Some other role';
  assert.throws(
    () => validateRbacPlan(unmanagedDescription),
    /canonical managed description/,
  );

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

test('live reconciliation parses realistic Azure CLI roleType, resolves immutable identities and produces a deterministic plan fingerprint without mutation', () => {
  const state = createAzureState();
  const { live, calls } = liveFor(state);
  assert.deepEqual(mutationCalls(calls), []);
  assert.equal(live.mode, 'live-reconcile');
  assert.equal(live.status, 'ready');
  assert.equal(live.account.subscriptionId, subscriptionId);
  assert.equal(live.account.tenantId, tenantId);
  assert.match(live.planFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(live.identities.length, matrix.length);
  const provisioning = live.identities.find(
    (identity) => identity.environment === 'azure-provisioning',
  );
  assert.deepEqual(
    {
      appObjectId: provisioning.appObjectId,
      appId: provisioning.appId,
      principalId: provisioning.principalId,
      oidcSubject: provisioning.oidcSubject,
    },
    {
      appObjectId: provisioningObjectId,
      appId: provisioningAppId,
      principalId: provisioningPrincipalId,
      oidcSubject:
        'repo:peterjokumsen/peterjokumsen-nx-workspace:environment:azure-provisioning',
    },
  );
  assert.ok(
    live.roleChanges.every(
      (change) =>
        change.operation === 'no-op' && change.proposedPermissions.length === 1,
    ),
  );
  assert.ok(
    live.roleChanges
      .filter((change) => !change.roleName.startsWith('PJ Nx '))
      .every((change) => change.ownership === 'deterministic-id'),
  );
  assert.ok(
    live.roleChanges
      .filter((change) => change.roleName.startsWith('PJ Nx '))
      .every((change) => change.ownership === 'adopted-managed-description'),
  );
  assert.ok(
    live.assignmentChanges.every((change) => change.operation === 'present'),
  );
  assert.deepEqual(live.affectedAssignments, []);
  assert.ok(
    calls.some(
      (args) =>
        args[0] === 'role' &&
        args[1] === 'definition' &&
        args[2] === 'list' &&
        args.includes('--custom-role-only') &&
        args.includes('true'),
    ),
  );
  const shuffled = createAzureState({
    roles: [...state.roles].reverse(),
    assignments: [...state.assignments].reverse(),
  });
  const second = liveFor(shuffled);
  assert.equal(second.live.planFingerprint, live.planFingerprint);
});

test('live reconciliation verifies every mandatory assignment and rejects missing app or infrastructure assignments without repair', () => {
  const plan = canonicalPlan();
  const { live, calls } = liveFor(createAzureState(), plan);
  assert.equal(live.assignmentInventoryComplete, true);
  assert.equal(live.inheritedAssignmentsConsidered, true);
  assert.equal(live.assignmentInventory.length, 16);
  const mandatory = live.assignmentInventory.filter(
    (entry) => entry.category === 'mandatory',
  );
  assert.equal(mandatory.length, matrix.length);
  assert.equal(
    new Set(mandatory.map((entry) => entry.environment)).size,
    matrix.length,
  );
  assert.ok(
    mandatory.every(
      (entry) =>
        entry.authorization === 'mandatory' &&
        /^[0-9a-f-]{36}$/.test(entry.assignmentGuid) &&
        entry.roleDefinitionId.endsWith(entry.roleDefinitionGuid),
    ),
  );
  const optional = live.assignmentInventory.filter(
    (entry) => entry.category === 'optional',
  );
  assert.equal(optional.length, 4);
  assert.ok(
    optional.every(
      (entry) =>
        entry.authorization === 'explicitly-authorized-optional' &&
        entry.principalId === provisioningPrincipalId,
    ),
  );
  assert.deepEqual(mutationCalls(calls), []);

  const basePlan = createRbacRemediationPlan({
    subscriptionId,
    tenantId,
    workspaceRoot,
  });
  const base = liveFor(createAzureState(), basePlan);
  assert.equal(base.live.assignmentInventory.length, 16);
  assert.ok(
    base.live.assignmentInventory
      .filter((entry) => entry.category === 'optional')
      .every((entry) => entry.authorization === 'existing-canonical-optional'),
  );
  assert.deepEqual(base.live.assignmentChanges, []);
  assert.deepEqual(mutationCalls(base.calls), []);

  const missingApp = createAzureState();
  missingApp.assignments = missingApp.assignments.filter(
    (assignment) =>
      assignment.principalId !== identityFor('blog-preview').principalId,
  );
  const appFake = createFakeAz(missingApp);
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan,
        runAz: appFake.runAz,
        workspaceRoot,
      }),
    /Missing mandatory RBAC assignment.*blog-preview-deployer.*incomplete/,
  );
  assert.deepEqual(mutationCalls(appFake.calls), []);

  const missingInfrastructure = createAzureState();
  missingInfrastructure.assignments = missingInfrastructure.assignments.filter(
    (assignment) =>
      assignment.principalId !== identityFor('azure-what-if').principalId,
  );
  const infraFake = createFakeAz(missingInfrastructure);
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan,
        runAz: infraFake.runAz,
        workspaceRoot,
      }),
    /Missing mandatory RBAC assignment.*nx-azure-what-if/,
  );
  assert.deepEqual(mutationCalls(infraFake.calls), []);

  const empty = createAzureState({ assignments: [] });
  const emptyFake = createFakeAz(empty);
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan,
        runAz: emptyFake.runAz,
        workspaceRoot,
      }),
    /Missing mandatory RBAC assignment/,
  );
  assert.deepEqual(mutationCalls(emptyFake.calls), []);
});

test('live reconciliation rejects unexpected privileged, token-read, cross-app, inherited and unauthorized infrastructure assignments', () => {
  const plan = canonicalPlan();
  const blogSwaScope = `/subscriptions/${subscriptionId}/resourceGroups/blog-swa-rg/providers/Microsoft.Web/staticSites/blog-static-web-app`;
  const bbScoreSwaScope = `/subscriptions/${subscriptionId}/resourceGroups/bb-score-swa-rg/providers/Microsoft.Web/staticSites/bb-score-static-web-app`;
  const subscriptionScope = `/subscriptions/${subscriptionId}`;
  const contributorRoleId = roleDefinitionId(
    'b24988ac-6180-42a0-ab88-20f7382dd24c',
  );
  const previewRoleGuid = roleNamed(
    createAzureState(),
    'PJ Nx CD SWA preview v1',
  ).name;
  const provisioningRoleGuid = roleNamed(
    createAzureState(),
    'PJ Nx Infra provisioning 00000000 v1',
  ).name;
  const cases = [
    [
      'contributor broader inherited grant',
      {
        id: assignmentId(subscriptionScope, 'test:extra-contributor'),
        principalId: identityFor('blog-preview').principalId,
        roleDefinitionId: contributorRoleId,
        roleDefinitionName: 'Contributor',
        scope: subscriptionScope,
      },
      /unexpected assignment.*Contributor.*inherited\/broader scope/,
    ],
    [
      'cleanup identity gets token-read role',
      {
        id: assignmentId(blogSwaScope, 'test:token-read-extra'),
        principalId: identityFor('blog-cleanup').principalId,
        roleDefinitionId: roleDefinitionId(previewRoleGuid),
        roleDefinitionName: 'PJ Nx CD SWA preview v1',
        scope: blogSwaScope,
      },
      /unexpected assignment.*PJ Nx CD SWA preview v1/,
    ],
    [
      'cross-app preview permission',
      {
        id: assignmentId(bbScoreSwaScope, 'test:cross-app-extra'),
        principalId: identityFor('blog-preview').principalId,
        roleDefinitionId: roleDefinitionId(previewRoleGuid),
        roleDefinitionName: 'PJ Nx CD SWA preview v1',
        scope: bbScoreSwaScope,
      },
      /unexpected assignment.*bb-score-static-web-app/,
    ],
    [
      'app identity gets unauthorized infrastructure privilege',
      {
        id: assignmentId(subscriptionScope, 'test:app-infra-extra'),
        principalId: identityFor('blog-preview').principalId,
        roleDefinitionId: roleDefinitionId(provisioningRoleGuid),
        roleDefinitionName: 'PJ Nx Infra provisioning 00000000 v1',
        scope: subscriptionScope,
      },
      /unexpected assignment.*PJ Nx Infra provisioning/,
    ],
    [
      'management-group inherited assignment',
      {
        id: assignmentId(
          '/providers/Microsoft.Management/managementGroups/example',
          'test:mg-inherited',
        ),
        principalId: identityFor('blog-production').principalId,
        roleDefinitionId: contributorRoleId,
        roleDefinitionName: 'Contributor',
        scope: '/providers/Microsoft.Management/managementGroups/example',
      },
      /unexpected assignment.*inherited\/broader scope/,
    ],
  ];
  for (const [label, assignment, pattern] of cases) {
    const state = createAzureState();
    state.assignments.push(assignment);
    const fake = createFakeAz(state);
    assert.throws(
      () =>
        createLiveRbacReconciliation({
          plan,
          runAz: fake.runAz,
          workspaceRoot,
        }),
      pattern,
      label,
    );
    assert.deepEqual(mutationCalls(fake.calls), [], label);
  }
});

test('live reconciliation fails closed on incomplete, duplicate-id or malformed assignment inventories', () => {
  const plan = canonicalPlan();
  const duplicateIdState = createAzureState();
  const first = duplicateIdState.assignments[0];
  duplicateIdState.assignments.push({
    ...duplicateIdState.assignments[1],
    id: first.id,
  });
  const duplicateFake = createFakeAz(duplicateIdState);
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan,
        runAz: duplicateFake.runAz,
        workspaceRoot,
      }),
    /Duplicate immutable role assignment id/,
  );
  assert.deepEqual(mutationCalls(duplicateFake.calls), []);

  const invalidIdState = createAzureState();
  invalidIdState.assignments[0].id =
    '/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Authorization/roleAssignments/not-a-guid';
  const invalidIdFake = createFakeAz(invalidIdState);
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan,
        runAz: invalidIdFake.runAz,
        workspaceRoot,
      }),
    /invalid immutable assignment id/,
  );
  assert.deepEqual(mutationCalls(invalidIdFake.calls), []);

  const invalidRoleIdState = createAzureState();
  invalidRoleIdState.assignments[0].roleDefinitionId =
    '/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Authorization/roleDefinitions/not-a-guid';
  const invalidRoleIdFake = createFakeAz(invalidRoleIdState);
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan,
        runAz: invalidRoleIdFake.runAz,
        workspaceRoot,
      }),
    /invalid immutable role definition id/,
  );
  assert.deepEqual(mutationCalls(invalidRoleIdFake.calls), []);
});

test('reviewed plan fingerprint covers unchanged mandatory inventory and rejects added, replaced or removed assignments', () => {
  const plan = canonicalPlan();
  const state = createAzureState();
  const reviewFake = createFakeAz(state);
  const reviewed = createLiveRbacReconciliation({
    plan,
    runAz: reviewFake.runAz,
    workspaceRoot,
  });
  const inventoryClone = structuredClone(reviewed);
  const mandatoryIndex = inventoryClone.assignmentInventory.findIndex(
    (entry) => entry.category === 'mandatory',
  );
  inventoryClone.assignmentInventory.splice(mandatoryIndex, 1);
  assert.notEqual(
    computeRbacPlanFingerprint(inventoryClone),
    reviewed.planFingerprint,
  );
  const replacedClone = structuredClone(reviewed);
  replacedClone.assignmentInventory[mandatoryIndex].assignmentId = assignmentId(
    replacedClone.assignmentInventory[mandatoryIndex].scope,
    'test:replaced-inventory',
  );
  replacedClone.assignmentInventory[mandatoryIndex].assignmentGuid =
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  assert.notEqual(
    computeRbacPlanFingerprint(replacedClone),
    reviewed.planFingerprint,
  );

  const replacedState = createAzureState();
  const blogPreviewAssignment = replacedState.assignments.find(
    (assignment) =>
      assignment.principalId === identityFor('blog-preview').principalId,
  );
  blogPreviewAssignment.id = assignmentId(
    blogPreviewAssignment.scope,
    'test:replaced-assignment',
  );
  const replacedFake = createFakeAz(replacedState);
  const replacedLive = createLiveRbacReconciliation({
    plan,
    runAz: replacedFake.runAz,
    workspaceRoot,
  });
  assert.notEqual(replacedLive.planFingerprint, reviewed.planFingerprint);
  assert.throws(
    () =>
      applyRbacRemediation({
        plan,
        reviewedFingerprint: reviewed.planFingerprint,
        runAz: replacedFake.runAz,
        workspaceRoot,
      }),
    /drifted/,
  );
  assert.deepEqual(mutationCalls(replacedFake.calls), []);

  const removedState = createAzureState();
  removedState.assignments = removedState.assignments.filter(
    (assignment) =>
      assignment.principalId !== identityFor('blog-cleanup').principalId,
  );
  const removedFake = createFakeAz(removedState);
  assert.throws(
    () =>
      applyRbacRemediation({
        plan,
        reviewedFingerprint: reviewed.planFingerprint,
        runAz: removedFake.runAz,
        workspaceRoot,
      }),
    /Missing mandatory RBAC assignment/,
  );
  assert.deepEqual(mutationCalls(removedFake.calls), []);

  const optionalAbsentPlan = canonicalPlan();
  const optionalAbsentState = stateWithoutProviderRoles();
  const optionalAbsentFake = createFakeAz(optionalAbsentState);
  const optionalAbsentReviewed = createLiveRbacReconciliation({
    plan: optionalAbsentPlan,
    runAz: optionalAbsentFake.runAz,
    workspaceRoot,
  });
  optionalAbsentState.assignments.push({
    id: assignmentId(
      `/subscriptions/${subscriptionId}/resourceGroups/blog-swa-rg`,
      'test:added-optional-after-review',
    ),
    principalId: provisioningPrincipalId,
    roleDefinitionId: roleDefinitionId(
      roleNamed(createAzureState(), 'azure-provisioning-provider-blog').name,
    ),
    roleDefinitionName: 'azure-provisioning-provider-blog',
    scope: `/subscriptions/${subscriptionId}/resourceGroups/blog-swa-rg`,
  });
  const addedFake = createFakeAz(optionalAbsentState);
  assert.throws(
    () =>
      applyRbacRemediation({
        plan: optionalAbsentPlan,
        reviewedFingerprint: optionalAbsentReviewed.planFingerprint,
        runAz: addedFake.runAz,
        workspaceRoot,
      }),
    /drifted|unexpected assignment/,
  );
  assert.deepEqual(mutationCalls(addedFake.calls), []);
});

test('optional provisioning assignments are explicitly authorized and drifted optional roles fail closed', () => {
  const plan = canonicalPlan();
  const missingOptional = stateWithoutProviderRoles();
  const missingFake = createFakeAz(missingOptional);
  const missingLive = createLiveRbacReconciliation({
    plan,
    runAz: missingFake.runAz,
    workspaceRoot,
  });
  assert.equal(
    missingLive.assignmentInventory.filter(
      (entry) => entry.category === 'mandatory',
    ).length,
    matrix.length,
  );
  assert.equal(
    missingLive.assignmentInventory.filter(
      (entry) => entry.category === 'optional',
    ).length,
    0,
  );
  assert.equal(
    missingLive.assignmentChanges.filter(
      (entry) => entry.operation === 'create',
    ).length,
    4,
  );
  assert.deepEqual(mutationCalls(missingFake.calls), []);

  const basePlan = createRbacRemediationPlan({
    subscriptionId,
    tenantId,
    workspaceRoot,
  });
  const authorized = liveFor(createAzureState(), plan);
  assert.ok(
    authorized.live.assignmentInventory
      .filter((entry) => entry.category === 'optional')
      .every(
        (entry) => entry.authorization === 'explicitly-authorized-optional',
      ),
  );
  const base = liveFor(createAzureState(), basePlan);
  assert.ok(
    base.live.assignmentInventory
      .filter((entry) => entry.category === 'optional')
      .every((entry) => entry.authorization === 'existing-canonical-optional'),
  );

  const unauthorizedProvider = createAzureState();
  const providerBlog = roleNamed(
    unauthorizedProvider,
    'azure-provisioning-provider-blog',
  );
  unauthorizedProvider.assignments.push({
    id: assignmentId(
      `/subscriptions/${subscriptionId}/resourceGroups/blog-swa-rg`,
      'test:provider-wrong-principal',
    ),
    principalId: identityFor('blog-preview').principalId,
    roleDefinitionId: roleDefinitionId(providerBlog.name),
    roleDefinitionName: providerBlog.roleName,
    scope: `/subscriptions/${subscriptionId}/resourceGroups/blog-swa-rg`,
  });
  const unauthorizedFake = createFakeAz(unauthorizedProvider);
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan,
        runAz: unauthorizedFake.runAz,
        workspaceRoot,
      }),
    /unexpected assignment/,
  );
  assert.deepEqual(mutationCalls(unauthorizedFake.calls), []);

  const driftedOptionalRole = createAzureState();
  roleNamed(
    driftedOptionalRole,
    'azure-provisioning-provider-dns',
  ).permissions[0].actions.push('Microsoft.Network/dnsZones/delete');
  const driftedFake = createFakeAz(driftedOptionalRole);
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan: basePlan,
        runAz: driftedFake.runAz,
        workspaceRoot,
      }),
    /Optional provisioning role 'azure-provisioning-provider-dns' permissions differ/,
  );
  assert.deepEqual(mutationCalls(driftedFake.calls), []);
});

test('live reconciliation rejects malformed Azure CLI responses before any mutation', () => {
  const cases = [
    [
      'role list is not an array',
      (state) => {
        state.roles = { unexpected: true };
      },
      /must return an array/,
    ],
    [
      'role missing permissions',
      (state) => {
        delete roleNamed(state, 'PJ Nx CD SWA preview v1').permissions;
      },
      /permission block/,
    ],
    [
      'empty permission blocks',
      (state) => {
        roleNamed(state, 'PJ Nx CD SWA preview v1').permissions = [];
      },
      /at least one permission block/,
    ],
    [
      'permission block is not an object',
      (state) => {
        roleNamed(state, 'PJ Nx CD SWA preview v1').permissions = ['bad'];
      },
      /must be an object/,
    ],
    [
      'permission actions are not an array',
      (state) => {
        roleNamed(state, 'PJ Nx CD SWA preview v1').permissions[0].actions =
          'Microsoft.Web/staticSites/read';
      },
      /actions must be an array/,
    ],
    [
      'permission action contains non-string',
      (state) => {
        roleNamed(state, 'PJ Nx CD SWA preview v1').permissions[0].actions.push(
          42,
        );
      },
      /non-empty strings/,
    ],
    [
      'wrong resource type',
      (state) => {
        roleNamed(state, 'PJ Nx CD SWA preview v1').type =
          'Microsoft.Authorization/roleAssignments';
      },
      /unexpected type/,
    ],
    [
      'roleType missing',
      (state) => {
        delete roleNamed(state, 'PJ Nx CD SWA preview v1').roleType;
      },
      /unexpected roleType/,
    ],
    [
      'built-in role returned',
      (state) => {
        roleNamed(state, 'PJ Nx CD SWA preview v1').roleType = 'BuiltInRole';
      },
      /non-custom role/,
    ],
    [
      'immutable id mismatch',
      (state) => {
        const role = roleNamed(state, 'PJ Nx CD SWA preview v1');
        role.id = roleDefinitionId(existingCleanupGuid);
      },
      /mismatched immutable id/,
    ],
    [
      'role from wrong subscription',
      (state) => {
        const role = roleNamed(state, 'PJ Nx CD SWA preview v1');
        role.id = `/subscriptions/ffffffff-ffff-4fff-8fff-ffffffffffff/providers/Microsoft.Authorization/roleDefinitions/${role.name}`;
      },
      /expected/,
    ],
    [
      'duplicate role ids',
      (state) => {
        state.roles.push({
          ...roleNamed(state, 'PJ Nx CD SWA preview v1'),
          roleName: 'Unrelated duplicate id',
        });
      },
      /Duplicate immutable role definition id/,
    ],
    [
      'assignment list not an array',
      (state) => {
        state.assignments = { value: [] };
      },
      /must be an array/,
    ],
    [
      'malformed assignment principal',
      (state) => {
        state.assignments[0].principalId = 'not-a-guid';
      },
      /malformed role assignment/,
    ],
    [
      'malformed assignment scope',
      (state) => {
        delete state.assignments[0].scope;
      },
      /malformed role assignment/,
    ],
  ];
  for (const [label, mutate, pattern] of cases) {
    const state = createAzureState();
    mutate(state);
    const fake = createFakeAz(state);
    assert.throws(
      () =>
        createLiveRbacReconciliation({
          plan: canonicalPlan(),
          runAz: fake.runAz,
          workspaceRoot,
        }),
      pattern,
      label,
    );
    assert.deepEqual(mutationCalls(fake.calls), [], label);
  }

  const state = createAzureState();
  const fake = createFakeAz(state);
  const invalidJsonRunAz = (args) =>
    args[0] === 'role' && args[1] === 'definition'
      ? 'not-json'
      : fake.runAz(args);
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan: canonicalPlan(),
        runAz: invalidJsonRunAz,
        workspaceRoot,
      }),
    /returned invalid JSON/,
  );
  assert.deepEqual(mutationCalls(fake.calls), []);
});

test('live reconciliation compares every permission block field and reports exact differences', () => {
  const extraAction = 'Microsoft.Web/staticSites/write';
  const fieldCases = [
    ['actions', 'removed', extraAction],
    ['notActions', 'removed', extraAction],
    ['dataActions', 'removed', extraAction],
    ['notDataActions', 'removed', extraAction],
  ];
  for (const [field, direction, action] of fieldCases) {
    const state = createAzureState();
    const role = roleNamed(state, 'PJ Nx CD SWA preview v1');
    role.permissions = [
      {
        actions: [
          'Microsoft.Web/staticSites/read',
          'Microsoft.Web/staticSites/listSecrets/action',
          'Microsoft.Web/staticSites/builds/read',
        ],
        notActions: [],
        dataActions: [],
        notDataActions: [],
      },
    ];
    if (field === 'actions') {
      role.permissions[0].actions.push(action);
    } else {
      role.permissions[0][field].push(action);
    }
    const { live, calls } = liveFor(state);
    const change = live.roleChanges.find(
      (entry) => entry.roleName === 'PJ Nx CD SWA preview v1',
    );
    assert.equal(change.operation, 'update', field);
    assert.equal(change.currentPermissions.length, 1, field);
    assert.equal(
      change.permissionDiff[field][direction].includes(action),
      true,
      field,
    );
    assert.equal(change.permissionDiff.blocks.current, 1, field);
    assert.deepEqual(mutationCalls(calls), [], field);
  }

  const state = createAzureState();
  const role = roleNamed(state, 'PJ Nx CD SWA preview v1');
  role.permissions = [
    {
      actions: [
        'Microsoft.Web/staticSites/read',
        'Microsoft.Web/staticSites/listSecrets/action',
        'Microsoft.Web/staticSites/builds/read',
        'Microsoft.Web/staticSites/builds/delete',
      ],
      notActions: [],
      dataActions: [],
      notDataActions: [],
    },
    {
      actions: ['Microsoft.Web/staticSites/write'],
      notActions: ['Microsoft.Web/staticSites/builds/delete'],
      dataActions: ['Microsoft.Storage/blobServices/containers/blobs/read'],
      notDataActions: [
        'Microsoft.Storage/blobServices/containers/blobs/delete',
      ],
    },
  ];
  const { live, calls } = liveFor(state);
  const change = live.roleChanges.find(
    (entry) => entry.roleName === 'PJ Nx CD SWA preview v1',
  );
  assert.equal(change.operation, 'update');
  assert.equal(change.currentPermissions.length, 2);
  assert.equal(change.proposedPermissions.length, 1);
  assert.deepEqual(change.permissionDiff.blocks, {
    current: 2,
    proposed: 1,
  });
  assert.deepEqual(change.permissionDiff.actions.removed, [
    'Microsoft.Web/staticSites/write',
  ]);
  assert.deepEqual(change.permissionDiff.notActions.removed, [
    'Microsoft.Web/staticSites/builds/delete',
  ]);
  assert.deepEqual(change.permissionDiff.dataActions.removed, [
    'Microsoft.Storage/blobServices/containers/blobs/read',
  ]);
  assert.deepEqual(change.permissionDiff.notDataActions.removed, [
    'Microsoft.Storage/blobServices/containers/blobs/delete',
  ]);
  assert.deepEqual(mutationCalls(calls), []);
});

test('live reconciliation rejects unowned roles and requires immutable role and identity ownership plus exact OIDC federation', () => {
  const plan = canonicalPlan();
  const cases = [
    [
      'unowned role name match',
      (state) => {
        roleNamed(state, 'PJ Nx CD SWA preview v1').description =
          'Unrelated administrative role';
      },
      /no verified managed ownership/,
    ],
    [
      'unrelated assignable scope',
      (state) => {
        roleNamed(state, 'PJ Nx CD SWA preview v1').assignableScopes.push(
          `/subscriptions/${subscriptionId}/resourceGroups/other-rg`,
        );
      },
      /assignable scopes/,
    ],
    [
      'built-in role collision',
      (state) => {
        roleNamed(state, 'PJ Nx CD SWA preview v1').roleType = 'BuiltInRole';
      },
      /non-custom role/,
    ],
    [
      'duplicate role definitions',
      (state) => {
        state.roles.push({
          ...roleNamed(state, 'PJ Nx CD SWA preview v1'),
          name: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          id: roleDefinitionId('dddddddd-dddd-4ddd-8ddd-dddddddddddd'),
        });
      },
      /Duplicate custom role definitions/,
    ],
    [
      'unrelated deterministic role id',
      (state) => {
        state.roles.push(
          roleDefinition({
            name: plan.roleDefinitions[0].deterministicGuid,
            roleName: 'Unrelated Existing Role',
            actions: ['Microsoft.Web/staticSites/read'],
          }),
        );
      },
      /unrelated role 'Unrelated Existing Role'/,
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
          displayName: PROVISIONING_APP_DISPLAY_NAME,
        });
      },
      /Multiple service principals/,
    ],
    [
      'service principal display name mismatch',
      (state) => {
        state.servicePrincipals.find(
          (principal) => principal.id === provisioningPrincipalId,
        ).displayName = 'renamed-provisioning-identity';
      },
      /does not match expected/,
    ],
    [
      'wrong federated subject',
      (state) => {
        state.federatedCredentials[provisioningObjectId][0].subject =
          'repo:someone/else:environment:azure-provisioning';
      },
      /exactly one exact OIDC federated credential/,
    ],
    [
      'wrong federated audience',
      (state) => {
        state.federatedCredentials[provisioningObjectId][0].audiences = [
          'wrong-audience',
        ];
      },
      /exactly one exact OIDC federated credential/,
    ],
    [
      'extra federated credential',
      (state) => {
        state.federatedCredentials[provisioningObjectId].push({
          name: 'extra',
          issuer: 'https://token.actions.githubusercontent.com',
          subject:
            'repo:peterjokumsen/peterjokumsen-nx-workspace:environment:other',
          audiences: ['api://AzureADTokenExchange'],
        });
      },
      /federated credentials; refusing ambiguous or extra OIDC federation/,
    ],
    [
      'missing federated credential',
      (state) => {
        state.federatedCredentials[provisioningObjectId] = [];
      },
      /exactly one exact OIDC federated credential/,
    ],
    [
      'unexpected assignment principal',
      (state) => {
        state.assignments.find(
          (assignment) =>
            assignment.principalId === identityFor('blog-preview').principalId,
        ).principalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      },
      /unexpected assignment/,
    ],
    [
      'unexpected assignment scope',
      (state) => {
        state.assignments.find(
          (assignment) =>
            assignment.principalId === identityFor('blog-preview').principalId,
        ).scope = `/subscriptions/${subscriptionId}`;
      },
      /unexpected assignment/,
    ],
    [
      'duplicate assignment pair',
      (state) => {
        const existing = state.assignments.find(
          (assignment) =>
            assignment.principalId === identityFor('blog-preview').principalId,
        );
        state.assignments.push({
          ...existing,
          id: assignmentId(existing.scope, 'test:duplicate-assignment'),
        });
      },
      /Duplicate existing role assignments/,
    ],
    [
      'provider assignment wrong principal',
      (state) => {
        state.assignments.find(
          (assignment) =>
            assignment.principalId === provisioningPrincipalId &&
            assignment.scope.includes('/resourceGroups/blog-swa-rg'),
        ).principalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      },
      /unexpected assignment/,
    ],
    [
      'provider assignment wrong scope',
      (state) => {
        state.assignments.find(
          (assignment) =>
            assignment.principalId === provisioningPrincipalId &&
            assignment.scope.includes('/resourceGroups/blog-swa-rg'),
        ).scope = `/subscriptions/${subscriptionId}/resourceGroups/other-rg`;
      },
      /unexpected assignment/,
    ],
  ];
  for (const [label, mutate, pattern] of cases) {
    const state = createAzureState();
    mutate(state);
    const fake = createFakeAz(state);
    assert.throws(
      () =>
        createLiveRbacReconciliation({
          plan,
          runAz: fake.runAz,
          workspaceRoot,
        }),
      pattern,
      label,
    );
    assert.deepEqual(mutationCalls(fake.calls), [], label);
  }

  const deterministicAdoption = createAzureState();
  const preview = roleNamed(deterministicAdoption, 'PJ Nx CD SWA preview v1');
  preview.description = 'description changed but immutable id is canonical';
  const canonicalGuid = plan.roleDefinitions.find(
    (role) => role.roleName === 'PJ Nx CD SWA preview v1',
  ).deterministicGuid;
  const oldGuid = preview.name;
  preview.name = canonicalGuid;
  preview.id = roleDefinitionId(canonicalGuid);
  for (const assignment of deterministicAdoption.assignments) {
    if (
      assignment.roleDefinitionId.toLowerCase() ===
      roleDefinitionId(oldGuid).toLowerCase()
    ) {
      assignment.roleDefinitionId = roleDefinitionId(canonicalGuid);
    }
  }
  const adopted = liveFor(deterministicAdoption);
  const adoptedPreview = adopted.live.roleChanges.find(
    (change) => change.roleName === 'PJ Nx CD SWA preview v1',
  );
  assert.equal(adoptedPreview.ownership, 'deterministic-id');
});

test('Family Quest no-op roles are allowed while any role or assignment change affecting Family Quest is rejected', () => {
  const state = createAzureState();
  const familyQuestAssignment = state.assignments.find(
    (assignment) =>
      assignment.principalId ===
      identityFor('family-quest-production').principalId,
  );
  assert.ok(familyQuestAssignment);
  const plan = canonicalPlan();
  const { live, runAz, calls } = liveFor(state, plan);
  const production = live.roleChanges.find(
    (change) => change.roleName === 'PJ Nx CD SWA production v1',
  );
  assert.equal(production.operation, 'no-op');
  assert.deepEqual(mutationCalls(calls), []);
  const applied = applyRbacRemediation({
    plan,
    reviewedFingerprint: live.planFingerprint,
    runAz,
    workspaceRoot,
  });
  assert.equal(
    applied.applied.some((entry) => entry.type === 'role-definition-upserted'),
    false,
  );
  assert.deepEqual(mutationCalls(calls), []);
  assert.equal(
    state.assignments.some(
      (assignment) => assignment.id === familyQuestAssignment.id,
    ),
    true,
  );

  const driftedState = createAzureState();
  roleNamed(
    driftedState,
    'PJ Nx CD SWA production v1',
  ).permissions[0].actions.push('Microsoft.Web/staticSites/write');
  const fake = createFakeAz(driftedState);
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan,
        runAz: fake.runAz,
        workspaceRoot,
      }),
    /Family Quest/,
  );
  assert.deepEqual(mutationCalls(fake.calls), []);

  const wrongFamilyQuestPrincipal = createAzureState();
  wrongFamilyQuestPrincipal.assignments.find(
    (assignment) =>
      assignment.principalId ===
      identityFor('family-quest-production').principalId,
  ).principalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const wrongFake = createFakeAz(wrongFamilyQuestPrincipal);
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan,
        runAz: wrongFake.runAz,
        workspaceRoot,
      }),
    /unexpected assignment/,
  );
  assert.deepEqual(mutationCalls(wrongFake.calls), []);
});

test('apply requires the exact reviewed fingerprint, revalidates live state immediately and fails closed on drift', () => {
  const plan = canonicalPlan();
  const state = stateWithoutProviderRoles();
  const previewRole = roleNamed(state, 'PJ Nx CD SWA preview v1');
  previewRole.permissions[0].actions.push(
    'Microsoft.Web/staticSites/builds/delete',
  );
  previewRole.permissions[0].actions.push('Microsoft.Web/staticSites/write');
  const initial = liveFor(state, plan);
  const fingerprint = initial.live.planFingerprint;
  assert.equal(
    initial.live.roleChanges
      .find((c) => c.operation === 'update')
      .permissionDiff.actions.removed.includes(
        'Microsoft.Web/staticSites/write',
      ),
    true,
  );

  assert.throws(
    () =>
      applyRbacRemediation({
        plan,
        reviewedFingerprint: 'not-a-fingerprint',
        runAz: initial.runAz,
        workspaceRoot,
      }),
    /64 lowercase hex characters/,
  );
  assert.throws(
    () =>
      applyRbacRemediation({
        plan,
        reviewedFingerprint: 'a'.repeat(64),
        runAz: initial.runAz,
        workspaceRoot,
      }),
    /drifted/,
  );
  assert.deepEqual(mutationCalls(initial.calls), []);

  previewRole.permissions[0].actions.push(
    'Microsoft.Web/staticSites/config/write',
  );
  const driftedFake = createFakeAz(state);
  assert.throws(
    () =>
      applyRbacRemediation({
        plan,
        reviewedFingerprint: fingerprint,
        runAz: driftedFake.runAz,
        workspaceRoot,
      }),
    /drifted/,
  );
  assert.deepEqual(mutationCalls(driftedFake.calls), []);
  assert.equal(
    state.roles.some((role) =>
      role.roleName.startsWith('azure-provisioning-provider-'),
    ),
    false,
  );

  const reviewFake = createFakeAz(state);
  const reviewed = createLiveRbacReconciliation({
    plan,
    runAz: reviewFake.runAz,
    workspaceRoot,
  });
  assert.notEqual(reviewed.planFingerprint, fingerprint);
  const applied = applyRbacRemediation({
    plan,
    reviewedFingerprint: reviewed.planFingerprint,
    runAz: reviewFake.runAz,
    workspaceRoot,
  });
  assert.equal(applied.status, 'applied');
  assert.equal(
    applied.applied.filter((entry) => entry.type === 'role-assignment-created')
      .length,
    4,
  );
  assert.equal(
    applied.applied.filter((entry) => entry.type === 'role-definition-upserted')
      .length,
    5,
  );
  const preview = roleNamed(state, 'PJ Nx CD SWA preview v1');
  assert.equal(preview.permissions.length, 1);
  assert.deepEqual(
    [...preview.permissions[0].actions].sort(),
    [
      'Microsoft.Web/staticSites/builds/delete',
      'Microsoft.Web/staticSites/builds/read',
      'Microsoft.Web/staticSites/listSecrets/action',
      'Microsoft.Web/staticSites/read',
    ].sort(),
  );
  assert.deepEqual(preview.permissions[0].notActions, []);
  assert.deepEqual(preview.permissions[0].dataActions, []);
  assert.deepEqual(preview.permissions[0].notDataActions, []);

  const after = liveFor(state, plan);
  assert.ok(
    after.live.roleChanges.every((change) => change.operation === 'no-op'),
  );
  assert.ok(
    after.live.assignmentChanges.every(
      (change) => change.operation === 'present',
    ),
  );
  const idempotent = applyRbacRemediation({
    plan,
    reviewedFingerprint: after.live.planFingerprint,
    runAz: after.runAz,
    workspaceRoot,
  });
  assert.equal(
    idempotent.applied.filter(
      (entry) => entry.type === 'role-definition-upserted',
    ).length,
    0,
  );
  assert.deepEqual(mutationCalls(after.calls), []);
});

test('apply reports partial failure outcomes and safe idempotent retry uses a new reviewed fingerprint', () => {
  const plan = canonicalPlan();
  const state = stateWithoutProviderRoles();
  const previewRole = roleNamed(state, 'PJ Nx CD SWA preview v1');
  previewRole.permissions[0].actions.push(
    'Microsoft.Web/staticSites/builds/delete',
  );
  previewRole.permissions[0].actions.push('Microsoft.Web/staticSites/write');
  const reviewFake = createFakeAz(state);
  const reviewed = createLiveRbacReconciliation({
    plan,
    runAz: reviewFake.runAz,
    workspaceRoot,
  });
  const failingFake = createFakeAz(state);
  let mutations = 0;
  const runAz = (args) => {
    if (
      args[0] === 'rest' ||
      (args[0] === 'role' && args[1] === 'assignment' && args[2] === 'create')
    ) {
      mutations += 1;
      if (mutations === 2) {
        throw new Error('Injected Azure mutation failure');
      }
    }
    return failingFake.runAz(args);
  };
  let failure;
  try {
    applyRbacRemediation({
      plan,
      reviewedFingerprint: reviewed.planFingerprint,
      runAz,
      workspaceRoot,
    });
  } catch (error) {
    failure = error;
  }
  assert.ok(failure);
  assert.match(failure.message, /Injected Azure mutation failure/);
  assert.equal(failure.partialResult.status, 'partial-failure');
  assert.equal(
    failure.partialResult.applied.filter(
      (entry) => entry.type === 'role-definition-upserted',
    ).length,
    1,
  );
  assert.equal(
    failure.partialResult.failedChange.type === 'role-definition' ||
      failure.partialResult.failedChange.type === 'role-assignment',
    true,
  );
  assert.ok(failure.partialResult.remainingChanges.length > 0);
  assert.equal(
    failure.partialResult.reviewedPlanFingerprint,
    reviewed.planFingerprint,
  );

  const retryFake = createFakeAz(state);
  const retryLive = createLiveRbacReconciliation({
    plan,
    runAz: retryFake.runAz,
    workspaceRoot,
  });
  assert.notEqual(retryLive.planFingerprint, reviewed.planFingerprint);
  const retried = applyRbacRemediation({
    plan,
    reviewedFingerprint: retryLive.planFingerprint,
    runAz: retryFake.runAz,
    workspaceRoot,
  });
  assert.equal(retried.status, 'applied');
  assert.equal(
    retried.applied.filter((entry) => entry.type === 'role-definition-upserted')
      .length,
    4,
  );
  const restCalls = [
    ...failingFake.calls.filter((args) => args[0] === 'rest'),
    ...retryFake.calls.filter((args) => args[0] === 'rest'),
  ];
  assert.equal(restCalls.length, 5);
  const final = liveFor(state, plan);
  assert.ok(
    final.live.roleChanges.every((change) => change.operation === 'no-op'),
  );
  assert.ok(
    final.live.assignmentChanges.every(
      (change) => change.operation === 'present',
    ),
  );
});

test('live reconciliation rejects tenant or subscription mismatch before any mutation', () => {
  const plan = canonicalPlan();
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
    assert.throws(
      () =>
        createLiveRbacReconciliation({
          plan,
          runAz,
          workspaceRoot,
        }),
      pattern,
      label,
    );
    assert.deepEqual(
      calls.map((args) => args.slice(0, 2)),
      [['account', 'show']],
    );
    assert.deepEqual(mutationCalls(calls), []);
  }

  const wrongActiveTenant = createAzureState();
  const fake = createFakeAz(wrongActiveTenant);
  let accountCalls = 0;
  const runAz = (args) => {
    if (args[0] === 'account' && args[1] === 'show') {
      accountCalls += 1;
      if (accountCalls === 2 && !args.includes('--subscription')) {
        return JSON.stringify({
          ...wrongActiveTenant.account,
          tenantId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        });
      }
    }
    return fake.runAz(args);
  };
  assert.throws(
    () =>
      createLiveRbacReconciliation({
        plan,
        runAz,
        workspaceRoot,
      }),
    /active tenant/,
  );
  assert.deepEqual(mutationCalls(fake.calls), []);
});

test('reconciliation validates tampered changes and fingerprint integrity', () => {
  const plan = canonicalPlan();
  const state = createAzureState();
  const { live } = liveFor(state, plan);
  const invalidLive = structuredClone(live);
  invalidLive.roleChanges[0].actions = ['Microsoft.Web/staticSites/read'];
  assert.throws(
    () => validateRbacReconciliation(invalidLive),
    /does not match the canonical plan/,
  );

  const fingerprintTampered = createAzureState();
  const reviewFake = createFakeAz(fingerprintTampered);
  const reviewed = createLiveRbacReconciliation({
    plan,
    runAz: reviewFake.runAz,
    workspaceRoot,
  });
  const tamperedFingerprint = structuredClone(reviewed);
  tamperedFingerprint.identities[0].principalId =
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  assert.throws(
    () => validateRbacReconciliation(tamperedFingerprint),
    /does not match its resolved identity|fingerprint does not match/,
  );
  const fingerprintOnlyTamper = structuredClone(reviewed);
  fingerprintOnlyTamper.planFingerprint = 'c'.repeat(64);
  assert.throws(
    () => validateRbacReconciliation(fingerprintOnlyTamper),
    /fingerprint does not match/,
  );
  assert.throws(
    () =>
      applyRbacRemediation({
        plan,
        reviewedFingerprint: 'b'.repeat(64),
        runAz: reviewFake.runAz,
        workspaceRoot,
      }),
    /drifted/,
  );
  assert.deepEqual(mutationCalls(reviewFake.calls), []);
});

test('RBAC CLI parser and option validation reject unsafe combinations and require reviewed fingerprints for apply', () => {
  const fingerprint = 'a'.repeat(64);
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
    '--plan-fingerprint',
    fingerprint,
  ]);
  assert.equal(withSeparator.tenant, tenantId);
  assert.equal(withSeparator.apply, true);
  assert.equal(withSeparator.planFingerprint, fingerprint);
  assert.equal(validateRbacReconcileOptions(withSeparator).mode, 'apply');
  assert.throws(
    () =>
      validateRbacReconcileOptions({
        ...parsed,
        apply: true,
        planFingerprint: fingerprint,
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
  assert.throws(
    () =>
      validateRbacReconcileOptions({
        ...withSeparator,
        planFingerprint: null,
      }),
    /--apply requires --plan-fingerprint/,
  );
  assert.throws(
    () =>
      validateRbacReconcileOptions({
        ...withSeparator,
        planFingerprint: 'A'.repeat(64),
      }),
    /64-character lowercase hex/,
  );
  assert.throws(
    () =>
      validateRbacReconcileOptions({
        ...parsed,
        planFingerprint: fingerprint,
      }),
    /only valid with --apply/,
  );
});
