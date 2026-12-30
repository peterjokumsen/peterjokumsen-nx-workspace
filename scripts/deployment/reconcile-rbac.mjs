#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { runCliMain } from '../ci/cli-args.mjs';
import { getSwaResource, loadDeploymentConfig } from './config.mjs';
import {
  assertSupportedAzureRbacActions,
  validateIdentityMatrix,
} from './identities.mjs';
import {
  deterministicGuid,
  FAMILY_QUEST_APP,
  INFRASTRUCTURE_DNS_RESOURCE_GROUP,
} from './onboarding-plan.mjs';

export const RECONCILE_RBAC_SCHEMA_VERSION = 1;
export const PROVISIONING_APP_DISPLAY_NAME = 'nx-azure-provisioning';

const LIVE_ROLE_OPERATIONS = Object.freeze([
  ['preview', 'app'],
  ['cleanup', 'app'],
  ['production', 'app'],
  ['what-if', 'infrastructure'],
  ['provisioning', 'infrastructure'],
]);
const GUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TARGET_VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FAMILY_QUEST_TARGET_PATTERN = /family-quest/i;
const PROVISIONING_PROVIDER_ROLE_PREFIX = 'azure-provisioning-provider-';
const PROVIDER_ROLE_KINDS = new Set([
  'application-resource-group',
  'dns-resource-group',
]);
const RESTRICTED_PRIVILEGED_ACTION_PATTERN =
  /\/(?:delete|listSecrets|roleAssignments|servicePrincipals)\//i;
const PRIVILEGED_NAMESPACE_PATTERN = /^Microsoft\.(?:Authorization|Graph)\//i;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function normalize(value) {
  return String(value ?? '').toLowerCase();
}

function uniqueSorted(actions) {
  return [...new Set(actions)].sort((left, right) => left.localeCompare(right));
}

function sameActions(left, right) {
  return (
    JSON.stringify(uniqueSorted(left ?? [])) ===
    JSON.stringify(uniqueSorted(right ?? []))
  );
}

function assertNoFamilyQuestTarget(value, label) {
  assert(
    !FAMILY_QUEST_TARGET_PATTERN.test(String(value ?? '')),
    `${label} must not target Family Quest.`,
  );
}

function validateTargetValue(value, label) {
  assert(
    typeof value === 'string' && TARGET_VALUE_PATTERN.test(value),
    `${label} must be an explicit Azure identifier.`,
  );
}

const RBAC_BOOLEAN_OPTIONS = Object.freeze({
  apply: 'apply',
  live: 'live',
  'authorize-provider-permissions': 'authorizeProviderPermissions',
  help: 'help',
});
const RBAC_VALUE_OPTIONS = Object.freeze({
  subscription: 'subscription',
  tenant: 'tenant',
  'workspace-root': 'workspaceRoot',
});

export function parseRbacReconcileArgs(argv) {
  const options = {
    subscription: null,
    tenant: null,
    workspaceRoot: process.cwd(),
    apply: false,
    live: false,
    authorizeProviderPermissions: false,
    help: false,
  };
  const seen = new Set();
  let optionsSeparatorSeen = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--' && !optionsSeparatorSeen) {
      optionsSeparatorSeen = true;
      continue;
    }
    assert(
      typeof argument === 'string' && argument.startsWith('--'),
      `Unexpected argument: '${String(argument)}'. Use --help for usage.`,
    );
    const [flag, inlineValue] = argument.slice(2).split('=', 2);
    assert(!seen.has(flag), `Duplicate option '--${flag}'.`);
    seen.add(flag);
    if (Object.hasOwn(RBAC_BOOLEAN_OPTIONS, flag)) {
      assert(
        inlineValue === undefined,
        `Option '--${flag}' does not take a value.`,
      );
      options[RBAC_BOOLEAN_OPTIONS[flag]] = true;
      continue;
    }
    assert(
      Object.hasOwn(RBAC_VALUE_OPTIONS, flag),
      `Unknown option '--${flag}'. Use --help for usage.`,
    );
    let value = inlineValue;
    if (value === undefined) {
      value = argv[index + 1];
      assert(
        value !== undefined && !value.startsWith('--'),
        `Option '--${flag}' requires a value.`,
      );
      index += 1;
    }
    assert(value.length > 0, `Option '--${flag}' requires a value.`);
    options[RBAC_VALUE_OPTIONS[flag]] = value;
  }
  return options;
}

export function validateRbacReconcileOptions(options) {
  if (options.help) {
    return { mode: 'help' };
  }
  validateTargetValue(options.subscription, '--subscription');
  assert(
    !(options.live && options.apply),
    '--live is read-only and cannot be combined with --apply.',
  );
  const liveMode = options.live || options.apply;
  if (options.tenant !== null) {
    validateTargetValue(options.tenant, '--tenant');
  }
  assert(
    !liveMode || options.tenant !== null,
    '--tenant <id> is required for --live and --apply.',
  );
  assert(
    typeof options.workspaceRoot === 'string' &&
      options.workspaceRoot.length > 0,
    '--workspace-root must be a path.',
  );
  let mode = 'dry-run';
  if (options.apply) {
    mode = 'apply';
  } else if (options.live) {
    mode = 'live-reconcile';
  }
  return { mode };
}

export function rbacReconcileUsage() {
  return [
    'Usage: node scripts/deployment/reconcile-rbac.mjs --subscription <id> [options]',
    '',
    'Default is a credential-free plan (no Azure calls or mutations).',
    '',
    'Options:',
    '  --subscription <id>                  Explicit Azure subscription id',
    '  --tenant <id>                        Expected Azure tenant id (required for --live/--apply)',
    '  --live                               Read-only live reconciliation with exact changes and affected assignments',
    '  --workspace-root <path>              Workspace root (default: cwd)',
    '  --authorize-provider-permissions     Include target-RG provider roles for provisioning',
    '  --apply                              Validate the complete plan and apply changes through Azure CLI',
    '  --help                               Show this help',
  ].join('\n');
}

function canonicalActionsForOperation(matrix, operation, scopeKind) {
  const entries = matrix.filter(
    (entry) =>
      entry.operation === operation &&
      (scopeKind === 'infrastructure'
        ? entry.app === 'infrastructure'
        : entry.app !== 'infrastructure'),
  );
  assert(
    entries.length > 0,
    `Identity matrix has no entries for '${operation}'.`,
  );
  const expected = uniqueSorted(entries[0].permissions.rbacActions);
  for (const entry of entries) {
    assert(
      JSON.stringify(uniqueSorted(entry.permissions.rbacActions)) ===
        JSON.stringify(expected),
      `Identity matrix entries for '${operation}' disagree on RBAC actions.`,
    );
  }
  return [...entries[0].permissions.rbacActions];
}

function buildProviderRoleDefinitions({ config, matrix, subscriptionId }) {
  const provisioning = matrix.find(
    (entry) =>
      entry.app === 'infrastructure' && entry.operation === 'provisioning',
  );
  assert(provisioning, 'Missing provisioning identity matrix entry.');
  const sets = provisioning.permissions.providerPermissionSets ?? [];
  const appSet = sets.find((set) => set.kind === 'application-resource-group');
  const dnsSet = sets.find((set) => set.kind === 'dns-resource-group');
  assert(appSet && dnsSet, 'Provisioning provider permission sets missing.');
  const roles = [];
  for (const app of config.applications) {
    if (
      app.name === FAMILY_QUEST_APP ||
      app.enabled !== true ||
      app.credentials !== 'shared'
    ) {
      continue;
    }
    const resource = getSwaResource(app, 'production');
    const scope = `/subscriptions/${subscriptionId}/resourceGroups/${resource.resourceGroup}`;
    roles.push({
      roleName: `azure-provisioning-provider-${app.name}`,
      scope,
      actions: [...appSet.actions],
      deterministicGuid: deterministicGuid(
        `infrastructure-provider-role:${appSet.kind}:${scope}`,
      ),
      kind: appSet.kind,
    });
  }
  const dnsScope = `/subscriptions/${subscriptionId}/resourceGroups/${INFRASTRUCTURE_DNS_RESOURCE_GROUP}`;
  roles.push({
    roleName: 'azure-provisioning-provider-dns',
    scope: dnsScope,
    actions: [...dnsSet.actions],
    deterministicGuid: deterministicGuid(
      `infrastructure-provider-role:${dnsSet.kind}:${dnsScope}`,
    ),
    kind: dnsSet.kind,
  });
  return roles;
}

export function createRbacRemediationPlan({
  subscriptionId,
  tenantId = null,
  workspaceRoot = process.cwd(),
  authorizeProviderPermissions = false,
}) {
  validateTargetValue(subscriptionId, '--subscription');
  if (tenantId !== null) {
    validateTargetValue(tenantId, '--tenant');
  }
  const config = loadDeploymentConfig(workspaceRoot);
  const matrix = validateIdentityMatrix(config);
  assert(
    !matrix.some(
      (entry) => entry.identityName === PROVISIONING_APP_DISPLAY_NAME,
    ),
    `Provisioning identity '${PROVISIONING_APP_DISPLAY_NAME}' conflicts with an existing deployment identity.`,
  );
  const roleDefinitions = [];
  for (const [operation, scopeKind] of LIVE_ROLE_OPERATIONS) {
    const suffix =
      scopeKind === 'infrastructure'
        ? ` ${subscriptionId.slice(0, 8)} v1`
        : ' v1';
    const roleName =
      scopeKind === 'infrastructure'
        ? `PJ Nx Infra ${operation}${suffix}`
        : `PJ Nx CD SWA ${operation}${suffix}`;
    const scope = `/subscriptions/${subscriptionId}`;
    roleDefinitions.push({
      roleName,
      scope,
      actions: canonicalActionsForOperation(matrix, operation, scopeKind),
      deterministicGuid: deterministicGuid(
        `rbac-remediation:${roleName}:${scope}`,
      ),
    });
  }
  const providerRoles = authorizeProviderPermissions
    ? buildProviderRoleDefinitions({ config, matrix, subscriptionId })
    : [];
  for (const role of providerRoles) {
    roleDefinitions.push(role);
  }
  const roleAssignments = providerRoles.map((role) => ({
    roleName: role.roleName,
    scope: role.scope,
    assigneeDisplayName: PROVISIONING_APP_DISPLAY_NAME,
  }));
  const plan = {
    schemaVersion: RECONCILE_RBAC_SCHEMA_VERSION,
    subscriptionId,
    tenantId,
    authorizeProviderPermissions,
    roleDefinitions,
    roleAssignments,
  };
  validateRbacPlan(plan);
  return plan;
}

function assertRoleActionsSafe(role) {
  assert(
    Array.isArray(role.actions) && role.actions.length > 0,
    `Role definition '${role.roleName}' requires least-privilege actions.`,
  );
  assert(
    new Set(role.actions).size === role.actions.length,
    `Role definition '${role.roleName}' has duplicate actions.`,
  );
  assert(
    role.actions.every((action) => !action.includes('*')),
    `Role definition '${role.roleName}' must not contain wildcard actions.`,
  );
  assertSupportedAzureRbacActions(
    role.actions,
    `Role definition '${role.roleName}'`,
  );
  if (role.roleName.startsWith('PJ Nx CD SWA ')) {
    assert(
      role.actions.every((action) =>
        action.startsWith('Microsoft.Web/staticSites/'),
      ),
      `Role definition '${role.roleName}' grants non-static-site actions.`,
    );
    return;
  }
  for (const action of role.actions) {
    assert(
      !RESTRICTED_PRIVILEGED_ACTION_PATTERN.test(action) &&
        !PRIVILEGED_NAMESPACE_PATTERN.test(action),
      `Role definition '${role.roleName}' contains over-privileged action '${action}'.`,
    );
  }
}

function validateRoleDefinitionTarget(role, subscriptionId) {
  assert(
    typeof role.roleName === 'string' && role.roleName.length > 0,
    'RBAC role definition requires a name.',
  );
  assertNoFamilyQuestTarget(
    role.roleName,
    `Role definition '${role.roleName}'`,
  );
  assert(
    GUID_PATTERN.test(String(role.deterministicGuid ?? '')),
    `Role definition '${role.roleName}' requires a deterministic immutable GUID.`,
  );
  const subscriptionScope = `/subscriptions/${normalize(subscriptionId)}`;
  assert(
    typeof role.scope === 'string' &&
      (normalize(role.scope) === subscriptionScope ||
        normalize(role.scope).startsWith(`${subscriptionScope}/`)),
    `Role definition '${role.roleName}' scope must target subscription '${subscriptionId}'.`,
  );
  assertNoFamilyQuestTarget(role.scope, `Role definition '${role.roleName}'`);
  if (PROVIDER_ROLE_KINDS.has(role.kind)) {
    assert(
      role.roleName.startsWith(PROVISIONING_PROVIDER_ROLE_PREFIX),
      `Provider role definition '${role.roleName}' must use the provider role prefix.`,
    );
    assert(
      role.scope.split('/').length === 5 &&
        role.scope.includes('/resourceGroups/'),
      `Provider role definition '${role.roleName}' must be scoped to one resource group.`,
    );
  } else {
    assert(
      role.kind === undefined &&
        role.scope === `/subscriptions/${subscriptionId}`,
      `Role definition '${role.roleName}' must have the explicit subscription scope.`,
    );
  }
  assertRoleActionsSafe(role);
}

export function validateRbacPlan(plan) {
  assert(
    plan?.schemaVersion === RECONCILE_RBAC_SCHEMA_VERSION,
    'Unsupported RBAC reconciliation plan schema.',
  );
  validateTargetValue(plan.subscriptionId, 'plan.subscriptionId');
  if (plan.tenantId !== null) {
    validateTargetValue(plan.tenantId, 'plan.tenantId');
  }
  assert(
    typeof plan.authorizeProviderPermissions === 'boolean',
    'plan.authorizeProviderPermissions must be a boolean.',
  );
  assert(
    Array.isArray(plan.roleDefinitions) && plan.roleDefinitions.length > 0,
    'RBAC reconciliation plan requires role definitions.',
  );
  const roleNames = new Set();
  const roleDefinitionIds = new Set();
  for (const role of plan.roleDefinitions) {
    validateRoleDefinitionTarget(role, plan.subscriptionId);
    assert(
      !roleNames.has(role.roleName),
      `Duplicate role definition '${role.roleName}' in RBAC plan.`,
    );
    roleNames.add(role.roleName);
    const guid = normalize(role.deterministicGuid);
    assert(
      !roleDefinitionIds.has(guid),
      `Duplicate deterministic role definition id '${role.deterministicGuid}' in RBAC plan.`,
    );
    roleDefinitionIds.add(guid);
  }
  assert(
    Array.isArray(plan.roleAssignments),
    'plan.roleAssignments must be an array.',
  );
  const assignmentKeys = new Set();
  for (const assignment of plan.roleAssignments) {
    assert(
      assignment.assigneeDisplayName === PROVISIONING_APP_DISPLAY_NAME,
      `RBAC assignment must target provisioning identity '${PROVISIONING_APP_DISPLAY_NAME}'.`,
    );
    assert(
      typeof assignment.roleName === 'string' &&
        roleNames.has(assignment.roleName),
      `RBAC assignment references unknown role '${String(assignment.roleName)}'.`,
    );
    assertNoFamilyQuestTarget(
      assignment.scope,
      `RBAC assignment '${assignment.roleName}'`,
    );
    const role = plan.roleDefinitions.find(
      (entry) => entry.roleName === assignment.roleName,
    );
    assert(
      PROVIDER_ROLE_KINDS.has(role.kind),
      `RBAC assignment '${assignment.roleName}' must target an explicitly authorized provider role.`,
    );
    assert(
      normalize(assignment.scope) === normalize(role.scope),
      `RBAC assignment '${assignment.roleName}' scope must match its provider role scope.`,
    );
    assert(
      plan.authorizeProviderPermissions === true,
      'Provider role assignments require explicit --authorize-provider-permissions.',
    );
    const key = `${assignment.roleName}|${normalize(assignment.scope)}`;
    assert(
      !assignmentKeys.has(key),
      `Duplicate RBAC assignment '${assignment.roleName}' at '${assignment.scope}'.`,
    );
    assignmentKeys.add(key);
  }
  return { valid: true };
}

const FIXED_AZ_DIRECTORIES = Object.freeze([
  '/usr/bin',
  '/bin',
  '/usr/local/bin',
  '/opt/az/bin',
]);

function resolveAzCommand() {
  for (const directory of FIXED_AZ_DIRECTORIES) {
    const candidate = `${directory}/az`;
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next fixed directory.
    }
  }
  throw new Error(
    'Azure CLI az was not found in the fixed trusted directories.',
  );
}

function defaultRunAz(args) {
  const result = spawnSync(resolveAzCommand(), args, {
    encoding: 'utf8',
    env: {
      ...process.env,
      AZURE_CORE_ONLY_SHOW_ERRORS: 'true',
    },
  });
  if (result.error) {
    throw new Error(`Unable to execute 'az': ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || '').trim();
    const suffix = detail ? ': ' + detail : '';
    throw new Error('Azure CLI command failed' + suffix);
  }
  return (result.stdout ?? '').trim();
}

function runAzJson(runAz, args, label) {
  const output = runAz(args);
  let parsed;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error(`${label} returned invalid JSON.`);
  }
  return parsed;
}

function roleDefinitionPath(subscriptionId, guid) {
  return `/subscriptions/${subscriptionId}/providers/Microsoft.Authorization/roleDefinitions/${guid}`;
}

function roleDescription(role) {
  return PROVIDER_ROLE_KINDS.has(role.kind)
    ? `Scoped provisioning provider writes for ${role.scope}`
    : 'Reconciled least-privilege deployment role from canonical identity matrix';
}

function normalizeRoleDefinition(raw) {
  assert(
    raw &&
      typeof raw.name === 'string' &&
      GUID_PATTERN.test(raw.name) &&
      typeof raw.roleName === 'string' &&
      raw.roleName.length > 0,
    'Azure returned a malformed custom role definition.',
  );
  return {
    id: typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : null,
    name: raw.name,
    roleName: raw.roleName,
    isCustom: raw.type === 'CustomRole' || raw.isCustom === true,
    actions: Array.isArray(raw.actions) ? [...raw.actions] : [],
    assignableScopes: Array.isArray(raw.assignableScopes)
      ? [...raw.assignableScopes]
      : [],
  };
}

function loadCustomRoleDefinitions({ subscriptionId, runAz }) {
  const raw = runAzJson(
    runAz,
    [
      'role',
      'definition',
      'list',
      '--custom-role',
      '--subscription',
      subscriptionId,
      '--query',
      '[].{id:id,name:name,roleName:roleName,type:type,actions:permissions[0].actions,assignableScopes:assignableScopes}',
      '--output',
      'json',
    ],
    'Azure custom role definition lookup',
  );
  assert(
    Array.isArray(raw),
    'Azure custom role definition lookup must return an array.',
  );
  const definitions = raw.map(normalizeRoleDefinition);
  const seenIds = new Set();
  for (const definition of definitions) {
    const id = normalize(definition.name);
    assert(
      !seenIds.has(id),
      `Duplicate immutable role definition id '${definition.name}' returned by Azure.`,
    );
    seenIds.add(id);
  }
  return definitions;
}

export function validateAzureAccount({ account, subscriptionId, tenantId }) {
  const observedSubscription = account?.subscriptionId ?? account?.id ?? null;
  const observedTenant = account?.tenantId ?? null;
  assert(
    normalize(observedSubscription) === normalize(subscriptionId),
    `Azure CLI subscription '${String(observedSubscription)}' does not match expected subscription '${subscriptionId}'.`,
  );
  assert(
    normalize(observedTenant) === normalize(tenantId),
    `Azure CLI tenant '${String(observedTenant)}' does not match expected tenant '${tenantId}'.`,
  );
  return {
    subscriptionId: observedSubscription,
    tenantId: observedTenant,
    name: account?.name ?? null,
  };
}

export function validateAzureTargetBeforeMutation({
  subscriptionId,
  tenantId,
  runAz = defaultRunAz,
}) {
  validateTargetValue(subscriptionId, '--subscription');
  validateTargetValue(tenantId, '--tenant');
  const raw = runAzJson(
    runAz,
    ['account', 'show', '--subscription', subscriptionId, '--output', 'json'],
    'Azure account validation',
  );
  return validateAzureAccount({
    account: {
      subscriptionId: raw?.id ?? raw?.subscriptionId ?? null,
      tenantId: raw?.tenantId ?? null,
      name: raw?.name ?? null,
    },
    subscriptionId,
    tenantId,
  });
}

function resolvePlannedRoleDefinitions({ plan, definitions }) {
  const resolutions = [];
  for (const role of plan.roleDefinitions) {
    const matchingName = definitions.filter(
      (definition) => definition.roleName === role.roleName,
    );
    assert(
      matchingName.length <= 1,
      `Duplicate custom role definitions found for '${role.roleName}'; refusing ambiguous role resolution.`,
    );
    const matchingGuid = definitions.filter(
      (definition) =>
        normalize(definition.name) === normalize(role.deterministicGuid),
    );
    for (const definition of matchingGuid) {
      assert(
        definition.roleName === role.roleName,
        `Deterministic role definition id '${role.deterministicGuid}' for '${role.roleName}' is already used by unrelated role '${definition.roleName}'.`,
      );
    }
    assert(
      matchingName.length === 1 || matchingGuid.length === 0,
      `Role definition '${role.roleName}' conflicts with an existing immutable role id.`,
    );
    if (matchingName.length === 1) {
      const existing = matchingName[0];
      assert(
        existing.isCustom,
        `Existing role definition '${role.roleName}' is not a custom role; refusing to modify an unrelated role.`,
      );
      assert(
        existing.assignableScopes.length === 1 &&
          normalize(existing.assignableScopes[0]) === normalize(role.scope),
        `Existing role definition '${role.roleName}' assignable scopes ${JSON.stringify(existing.assignableScopes)} conflict with expected '${role.scope}'; refusing to modify an unrelated role.`,
      );
      resolutions.push({
        role,
        guid: existing.name,
        operation: sameActions(existing.actions, role.actions)
          ? 'no-op'
          : 'update',
        currentActions: [...existing.actions],
      });
      continue;
    }
    resolutions.push({
      role,
      guid: role.deterministicGuid,
      operation: 'create',
      currentActions: [],
    });
  }
  const roleDefinitionIds = new Set();
  for (const resolution of resolutions) {
    const guid = normalize(resolution.guid);
    assert(
      !roleDefinitionIds.has(guid),
      `Duplicate resolved immutable role definition id '${resolution.guid}' in reconciliation plan.`,
    );
    roleDefinitionIds.add(guid);
  }
  return resolutions;
}

function resolveProvisioningIdentity({ runAz }) {
  const rawApps = runAzJson(
    runAz,
    [
      'ad',
      'app',
      'list',
      '--display-name',
      PROVISIONING_APP_DISPLAY_NAME,
      '--query',
      '[].{id:id,appId:appId,displayName:displayName}',
      '--output',
      'json',
    ],
    'Provisioning app registration lookup',
  );
  assert(
    Array.isArray(rawApps),
    'Provisioning app registration lookup must return an array.',
  );
  const apps = rawApps.filter(
    (entry) => entry?.displayName === PROVISIONING_APP_DISPLAY_NAME,
  );
  assert(
    apps.length > 0,
    `Provisioning app registration '${PROVISIONING_APP_DISPLAY_NAME}' not found.`,
  );
  assert(
    apps.length === 1,
    `Multiple Entra app registrations found for '${PROVISIONING_APP_DISPLAY_NAME}'; refusing ambiguous identity resolution.`,
  );
  const app = apps[0];
  assert(
    typeof app.appId === 'string' && app.appId.length > 0,
    `Provisioning app registration '${PROVISIONING_APP_DISPLAY_NAME}' has no immutable app id.`,
  );
  const rawServicePrincipals = runAzJson(
    runAz,
    [
      'ad',
      'sp',
      'list',
      '--filter',
      `appId eq '${app.appId}'`,
      '--query',
      '[].{id:id,appId:appId}',
      '--output',
      'json',
    ],
    'Provisioning service principal lookup',
  );
  assert(
    Array.isArray(rawServicePrincipals),
    'Provisioning service principal lookup must return an array.',
  );
  const servicePrincipals = rawServicePrincipals.filter(
    (entry) => normalize(entry?.appId) === normalize(app.appId),
  );
  assert(
    servicePrincipals.length > 0,
    `Service principal for '${PROVISIONING_APP_DISPLAY_NAME}' not found.`,
  );
  assert(
    servicePrincipals.length === 1,
    `Multiple service principals found for '${PROVISIONING_APP_DISPLAY_NAME}'; refusing ambiguous identity resolution.`,
  );
  const principalId = servicePrincipals[0].id;
  assert(
    typeof principalId === 'string' && principalId.length > 0,
    `Service principal for '${PROVISIONING_APP_DISPLAY_NAME}' has no immutable principal id.`,
  );
  return {
    displayName: PROVISIONING_APP_DISPLAY_NAME,
    appId: app.appId,
    principalId,
  };
}

function loadRoleAssignments({ subscriptionId, runAz }) {
  const raw = runAzJson(
    runAz,
    [
      'role',
      'assignment',
      'list',
      '--all',
      '--subscription',
      subscriptionId,
      '--query',
      '[].{id:id,principalId:principalId,roleDefinitionId:roleDefinitionId,scope:scope}',
      '--output',
      'json',
    ],
    'Azure role assignment lookup',
  );
  assert(
    Array.isArray(raw),
    'Azure role assignment lookup must return an array.',
  );
  return raw.map((entry) => {
    assert(
      entry &&
        typeof entry.id === 'string' &&
        entry.id.length > 0 &&
        typeof entry.principalId === 'string' &&
        entry.principalId.length > 0 &&
        typeof entry.roleDefinitionId === 'string' &&
        entry.roleDefinitionId.length > 0 &&
        typeof entry.scope === 'string' &&
        entry.scope.length > 0,
      'Azure returned a malformed role assignment.',
    );
    return { ...entry };
  });
}

function extractRoleDefinitionGuid(roleDefinitionId) {
  const match = /\/roleDefinitions\/([^/]+)$/i.exec(
    String(roleDefinitionId ?? ''),
  );
  assert(
    match && GUID_PATTERN.test(match[1]),
    `Role assignment references an invalid immutable role definition id '${String(roleDefinitionId)}'.`,
  );
  return match[1];
}

function buildAssignmentChanges({
  plan,
  resolutions,
  roleAssignments,
  principalId,
}) {
  if (plan.roleAssignments.length === 0) {
    return [];
  }
  assert(
    typeof principalId === 'string' && principalId.length > 0,
    'Provisioning principal id is required for planned role assignments.',
  );
  const resolutionByName = new Map(
    resolutions.map((resolution) => [resolution.role.roleName, resolution]),
  );
  return plan.roleAssignments.map((assignment) => {
    const resolution = resolutionByName.get(assignment.roleName);
    assert(resolution, `Missing role resolution for '${assignment.roleName}'.`);
    const roleDefinitionId = roleDefinitionPath(
      plan.subscriptionId,
      resolution.guid,
    );
    const matches = roleAssignments.filter(
      (existing) =>
        normalize(existing.principalId) === normalize(principalId) &&
        normalize(extractRoleDefinitionGuid(existing.roleDefinitionId)) ===
          normalize(resolution.guid) &&
        normalize(existing.scope) === normalize(assignment.scope),
    );
    assert(
      matches.length <= 1,
      `Duplicate existing role assignments found for '${assignment.roleName}' on '${assignment.scope}'; refusing ambiguous assignment state.`,
    );
    return {
      type: 'role-assignment',
      operation: matches.length === 1 ? 'present' : 'create',
      roleName: assignment.roleName,
      roleDefinitionId,
      roleDefinitionGuid: resolution.guid,
      scope: assignment.scope,
      assigneeDisplayName: assignment.assigneeDisplayName,
      principalId,
      assignmentId: matches[0]?.id ?? null,
    };
  });
}

function collectAffectedAssignments({ resolutions, roleAssignments }) {
  const affected = [];
  for (const resolution of resolutions) {
    const { role, guid } = resolution;
    const matches = roleAssignments.filter(
      (assignment) =>
        normalize(extractRoleDefinitionGuid(assignment.roleDefinitionId)) ===
        normalize(guid),
    );
    for (const assignment of matches) {
      assert(
        !FAMILY_QUEST_TARGET_PATTERN.test(assignment.scope),
        `Role definition '${role.roleName}' has an existing assignment on Family Quest scope '${assignment.scope}'; refusing to update a role that would affect Family Quest.`,
      );
    }
    if (resolution.operation !== 'update') {
      continue;
    }
    for (const assignment of matches) {
      affected.push({
        roleName: role.roleName,
        roleDefinitionId: roleDefinitionPath(
          role.scope.startsWith('/subscriptions/')
            ? role.scope.split('/')[2]
            : '',
          guid,
        ),
        roleDefinitionGuid: guid,
        assignmentId: assignment.id,
        principalId: assignment.principalId,
        scope: assignment.scope,
      });
    }
  }
  return affected.sort((left, right) =>
    `${left.roleName}|${left.assignmentId}`.localeCompare(
      `${right.roleName}|${right.assignmentId}`,
    ),
  );
}

export function validateRbacReconciliation(reconciliation) {
  assert(
    reconciliation?.schemaVersion === RECONCILE_RBAC_SCHEMA_VERSION,
    'Unsupported RBAC reconciliation schema.',
  );
  validateRbacPlan(reconciliation.plan);
  validateAzureAccount({
    account: reconciliation.account,
    subscriptionId: reconciliation.plan.subscriptionId,
    tenantId: reconciliation.plan.tenantId,
  });
  assert(
    Array.isArray(reconciliation.roleChanges) &&
      reconciliation.roleChanges.length ===
        reconciliation.plan.roleDefinitions.length,
    'RBAC reconciliation must resolve every planned role definition.',
  );
  const roleByName = new Map();
  const resolvedRoleDefinitionIds = new Set();
  for (const change of reconciliation.roleChanges) {
    assert(
      change.type === 'role-definition',
      `Unexpected role change type '${String(change.type)}'.`,
    );
    assert(
      ['create', 'update', 'no-op'].includes(change.operation),
      `Unsupported role change operation '${String(change.operation)}'.`,
    );
    const planned = reconciliation.plan.roleDefinitions.find(
      (role) => role.roleName === change.roleName,
    );
    assert(planned, `Unexpected role change for '${String(change.roleName)}'.`);
    assert(
      GUID_PATTERN.test(String(change.roleDefinitionGuid ?? '')),
      `Role change '${change.roleName}' requires an immutable role definition GUID.`,
    );
    const guid = normalize(change.roleDefinitionGuid);
    assert(
      !resolvedRoleDefinitionIds.has(guid),
      `Duplicate resolved role definition GUID '${change.roleDefinitionGuid}'.`,
    );
    resolvedRoleDefinitionIds.add(guid);
    assert(
      normalize(change.roleDefinitionId) ===
        normalize(
          roleDefinitionPath(
            reconciliation.plan.subscriptionId,
            change.roleDefinitionGuid,
          ),
        ),
      `Role change '${change.roleName}' has an invalid role definition id.`,
    );
    assert(
      normalize(change.scope) === normalize(planned.scope) &&
        sameActions(change.actions, planned.actions),
      `Role change '${change.roleName}' does not match the canonical plan.`,
    );
    assertNoFamilyQuestTarget(change.scope, `Role change '${change.roleName}'`);
    roleByName.set(change.roleName, change);
  }
  assert(
    Array.isArray(reconciliation.assignmentChanges) &&
      reconciliation.assignmentChanges.length ===
        reconciliation.plan.roleAssignments.length,
    'RBAC reconciliation must resolve every planned role assignment.',
  );
  const assignmentKeys = new Set();
  for (const change of reconciliation.assignmentChanges) {
    assert(
      change.type === 'role-assignment',
      `Unexpected assignment change type '${String(change.type)}'.`,
    );
    assert(
      ['create', 'present'].includes(change.operation),
      `Unsupported assignment change operation '${String(change.operation)}'.`,
    );
    const planned = reconciliation.plan.roleAssignments.find(
      (assignment) =>
        assignment.roleName === change.roleName &&
        normalize(assignment.scope) === normalize(change.scope),
    );
    assert(
      planned,
      `Unexpected role assignment change for '${String(change.roleName)}'.`,
    );
    assert(
      change.assigneeDisplayName === PROVISIONING_APP_DISPLAY_NAME &&
        planned.assigneeDisplayName === PROVISIONING_APP_DISPLAY_NAME,
      'RBAC assignment changes must only target the provisioning identity.',
    );
    assert(
      typeof change.principalId === 'string' && change.principalId.length > 0,
      'RBAC assignment change requires an immutable provisioning principal id.',
    );
    const roleChange = roleByName.get(change.roleName);
    assert(
      roleChange,
      `Role assignment '${change.roleName}' lacks a role change.`,
    );
    assert(
      normalize(change.roleDefinitionGuid) ===
        normalize(roleChange.roleDefinitionGuid) &&
        normalize(change.roleDefinitionId) ===
          normalize(roleChange.roleDefinitionId),
      `Role assignment '${change.roleName}' must use the resolved immutable role definition id.`,
    );
    assertNoFamilyQuestTarget(
      change.scope,
      `Role assignment '${change.roleName}'`,
    );
    const key = `${change.roleName}|${normalize(change.scope)}`;
    assert(
      !assignmentKeys.has(key),
      `Duplicate assignment change '${change.roleName}' at '${change.scope}'.`,
    );
    assignmentKeys.add(key);
  }
  assert(
    Array.isArray(reconciliation.affectedAssignments),
    'RBAC reconciliation must report affected assignments.',
  );
  for (const assignment of reconciliation.affectedAssignments) {
    assertNoFamilyQuestTarget(
      assignment.scope,
      `Affected assignment '${String(assignment.assignmentId)}'`,
    );
  }
  return { valid: true };
}

export function createLiveRbacReconciliation({ plan, runAz = defaultRunAz }) {
  validateRbacPlan(plan);
  assert(
    plan.tenantId !== null,
    '--tenant <id> is required for read-only live reconciliation.',
  );
  const account = validateAzureTargetBeforeMutation({
    subscriptionId: plan.subscriptionId,
    tenantId: plan.tenantId,
    runAz,
  });
  const definitions = loadCustomRoleDefinitions({
    subscriptionId: plan.subscriptionId,
    runAz,
  });
  const resolutions = resolvePlannedRoleDefinitions({ plan, definitions });
  const roleAssignments = loadRoleAssignments({
    subscriptionId: plan.subscriptionId,
    runAz,
  });
  let principalId = null;
  if (plan.roleAssignments.length > 0) {
    principalId = resolveProvisioningIdentity({ runAz }).principalId;
  }
  const assignmentChanges = buildAssignmentChanges({
    plan,
    resolutions,
    roleAssignments,
    principalId,
  });
  const affectedAssignments = collectAffectedAssignments({
    resolutions,
    roleAssignments,
  });
  const roleChanges = resolutions.map((resolution) => ({
    type: 'role-definition',
    operation: resolution.operation,
    roleName: resolution.role.roleName,
    roleDefinitionGuid: resolution.guid,
    roleDefinitionId: roleDefinitionPath(plan.subscriptionId, resolution.guid),
    scope: resolution.role.scope,
    actions: [...resolution.role.actions],
    ...(resolution.operation === 'update'
      ? { currentActions: [...resolution.currentActions] }
      : {}),
    ...(resolution.role.kind ? { kind: resolution.role.kind } : {}),
  }));
  const reconciliation = {
    schemaVersion: RECONCILE_RBAC_SCHEMA_VERSION,
    status: 'ready',
    mode: 'live-reconcile',
    subscriptionId: plan.subscriptionId,
    tenantId: plan.tenantId,
    account,
    authorizeProviderPermissions: plan.authorizeProviderPermissions,
    plan,
    changes: [...roleChanges, ...assignmentChanges],
    roleChanges,
    assignmentChanges,
    affectedAssignments,
    valid: true,
    conflicts: [],
  };
  validateRbacReconciliation(reconciliation);
  return reconciliation;
}

function roleDefinitionBody(role) {
  return {
    properties: {
      roleName: role.roleName,
      description: role.description,
      type: 'CustomRole',
      permissions: [
        {
          actions: role.actions,
          notActions: [],
          dataActions: [],
          notDataActions: [],
        },
      ],
      assignableScopes: [role.scope],
    },
  };
}

export function applyRbacRemediation({
  plan,
  reconciliation,
  runAz = defaultRunAz,
}) {
  validateRbacPlan(plan);
  const live =
    reconciliation ??
    createLiveRbacReconciliation({
      plan,
      runAz,
    });
  validateRbacReconciliation(live);
  assert(
    normalize(live.plan.subscriptionId) === normalize(plan.subscriptionId) &&
      normalize(live.plan.tenantId) === normalize(plan.tenantId),
    'RBAC reconciliation target does not match the approved plan target.',
  );
  const applied = [];
  for (const change of live.roleChanges) {
    if (change.operation === 'no-op') {
      applied.push({
        type: 'role-definition-unchanged',
        roleName: change.roleName,
        roleDefinitionId: change.roleDefinitionId,
        scope: change.scope,
        actions: change.actions,
      });
      continue;
    }
    const url = `https://management.azure.com${change.roleDefinitionId}?api-version=2022-04-01`;
    runAz([
      'rest',
      '--method',
      'PUT',
      '--url',
      url,
      '--body',
      JSON.stringify(
        roleDefinitionBody({
          roleName: change.roleName,
          actions: change.actions,
          scope: change.scope,
          description: roleDescription(change),
        }),
      ),
      '--only-show-errors',
    ]);
    applied.push({
      type: 'role-definition-upserted',
      operation: change.operation,
      roleName: change.roleName,
      roleDefinitionId: change.roleDefinitionId,
      scope: change.scope,
      actions: change.actions,
    });
  }
  for (const change of live.assignmentChanges) {
    if (change.operation === 'present') {
      applied.push({
        type: 'role-assignment-present',
        roleName: change.roleName,
        scope: change.scope,
        assigneeDisplayName: change.assigneeDisplayName,
        principalId: change.principalId,
        roleDefinitionId: change.roleDefinitionId,
      });
      continue;
    }
    runAz([
      'role',
      'assignment',
      'create',
      '--assignee-object-id',
      change.principalId,
      '--assignee-principal-type',
      'ServicePrincipal',
      '--role',
      change.roleDefinitionId,
      '--scope',
      change.scope,
      '--subscription',
      live.plan.subscriptionId,
      '--only-show-errors',
    ]);
    applied.push({
      type: 'role-assignment-created',
      roleName: change.roleName,
      scope: change.scope,
      assigneeDisplayName: change.assigneeDisplayName,
      principalId: change.principalId,
      roleDefinitionId: change.roleDefinitionId,
    });
  }
  return {
    status: 'applied',
    mode: 'apply',
    subscriptionId: live.plan.subscriptionId,
    tenantId: live.plan.tenantId,
    account: live.account,
    applied,
  };
}

async function runCli(argv) {
  const options = parseRbacReconcileArgs(argv);
  if (options.help) {
    process.stdout.write(`${rbacReconcileUsage()}\n`);
    return;
  }
  validateRbacReconcileOptions(options);
  const plan = createRbacRemediationPlan({
    subscriptionId: options.subscription,
    tenantId: options.tenant,
    workspaceRoot: options.workspaceRoot,
    authorizeProviderPermissions: options.authorizeProviderPermissions,
  });
  if (options.apply) {
    const reconciliation = createLiveRbacReconciliation({ plan });
    const result = applyRbacRemediation({ plan, reconciliation });
    process.stdout.write(
      `${JSON.stringify({ ...result, authorizeProviderPermissions: options.authorizeProviderPermissions }, null, 2)}\n`,
    );
    return;
  }
  if (options.live) {
    const reconciliation = createLiveRbacReconciliation({ plan });
    process.stdout.write(`${JSON.stringify(reconciliation, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    `${JSON.stringify({ status: 'planned', mode: 'dry-run', plan }, null, 2)}\n`,
  );
}

runCliMain(import.meta.url, runCli);
