import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  applyRbacRemediation,
  createRbacRemediationPlan,
  parseRbacReconcileArgs,
  PROVISIONING_APP_DISPLAY_NAME,
} from './reconcile-rbac.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const subscriptionId = '00000000-0000-0000-0000-000000000000';

function planByName(plan) {
  return new Map(plan.roleDefinitions.map((role) => [role.roleName, role]));
}

test('RBAC remediation plan matches canonical operations and excludes FQ provider scope', () => {
  const plan = createRbacRemediationPlan({
    subscriptionId,
    workspaceRoot,
  });
  assert.equal(plan.authorizeProviderPermissions, false);
  assert.deepEqual(plan.roleAssignments, []);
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

test('RBAC remediation apply is idempotent and only creates missing assignments', () => {
  const existingRoles = new Map([
    ['PJ Nx CD SWA preview v1', 'preview-guid'],
    ['PJ Nx CD SWA cleanup v1', 'cleanup-guid'],
    ['PJ Nx CD SWA production v1', 'production-guid'],
    ['PJ Nx Infra what-if 00000000 v1', 'what-if-guid'],
    ['PJ Nx Infra provisioning 00000000 v1', 'provisioning-guid'],
  ]);
  const assignments = new Set();
  const calls = [];
  const runAz = (args) => {
    calls.push(args);
    if (args[0] === 'role' && args[1] === 'definition') {
      const roleName = args[args.indexOf('--name') + 1];
      return existingRoles.get(roleName) ?? '';
    }
    if (args[0] === 'ad' && args[1] === 'app') {
      return 'provisioning-app-id';
    }
    if (args[0] === 'ad' && args[1] === 'sp') {
      return 'provisioning-sp-id';
    }
    if (args[0] === 'role' && args[1] === 'assignment') {
      const roleName = args[args.indexOf('--role') + 1];
      const scope = args[args.indexOf('--scope') + 1];
      const key = `${roleName}|${scope}`;
      if (args[2] === 'list') {
        return assignments.has(key) ? 'existing-assignment-id' : '';
      }
      if (args[2] === 'create') {
        assignments.add(key);
        return '';
      }
    }
    if (args[0] === 'rest') {
      assert.equal(args[args.indexOf('--method') + 1], 'PUT');
      return '';
    }
    throw new Error(`Unexpected az call: ${args.join(' ')}`);
  };
  const plan = createRbacRemediationPlan({
    subscriptionId,
    workspaceRoot,
    authorizeProviderPermissions: true,
  });
  const first = applyRbacRemediation({ plan, runAz });
  assert.equal(first.status, 'applied');
  assert.equal(
    first.applied.filter((entry) => entry.type === 'role-assignment-created')
      .length,
    4,
  );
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
    calls.filter((args) => args[0] === 'rest').length,
    2 * plan.roleDefinitions.length,
  );
});

test('RBAC CLI parser rejects unknown or duplicate options and supports help', () => {
  const parsed = parseRbacReconcileArgs([
    '--subscription',
    subscriptionId,
    '--authorize-provider-permissions',
    '--apply',
  ]);
  assert.equal(parsed.subscription, subscriptionId);
  assert.equal(parsed.authorizeProviderPermissions, true);
  assert.equal(parsed.apply, true);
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
    '--apply',
  ]);
  assert.equal(withSeparator.subscription, subscriptionId);
  assert.equal(withSeparator.apply, true);
});
