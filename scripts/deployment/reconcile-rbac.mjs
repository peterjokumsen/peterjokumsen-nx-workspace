#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
export const MANAGED_ROLE_DESCRIPTION =
  'Reconciled least-privilege deployment role from canonical identity matrix';

const LIVE_ROLE_OPERATIONS = Object.freeze([
  ['preview', 'app'],
  ['cleanup', 'app'],
  ['production', 'app'],
  ['what-if', 'infrastructure'],
  ['provisioning', 'infrastructure'],
]);
const GUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;
const TARGET_VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FAMILY_QUEST_TARGET_PATTERN = /family-quest/i;
const PROVISIONING_PROVIDER_ROLE_PREFIX = 'azure-provisioning-provider-';
const PROVIDER_ROLE_KINDS = new Set([
  'application-resource-group',
  'dns-resource-group',
]);
const ROLE_DEFINITION_TYPE = 'Microsoft.Authorization/roleDefinitions';
const CUSTOM_ROLE_TYPE = 'CustomRole';
const BUILT_IN_ROLE_TYPE = 'BuiltInRole';
const RESTRICTED_PRIVILEGED_ACTION_PATTERN =
  /\/(?:delete|listSecrets|roleAssignments|servicePrincipals)\//i;
const PRIVILEGED_NAMESPACE_PATTERN = /^Microsoft\.(?:Authorization|Graph)\//i;
const PERMISSION_FIELDS = Object.freeze([
  'actions',
  'notActions',
  'dataActions',
  'notDataActions',
]);

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function normalize(value) {
  return String(value ?? '').toLowerCase();
}

function uniqueSorted(values) {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort((left, right) => left.localeCompare(right))
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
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

function assertGuid(value, label) {
  assert(
    typeof value === 'string' && GUID_PATTERN.test(value),
    `${label} must be an immutable GUID.`,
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
  'plan-fingerprint': 'planFingerprint',
  'workspace-root': 'workspaceRoot',
});

export function parseRbacReconcileArgs(argv) {
  const options = {
    subscription: null,
    tenant: null,
    planFingerprint: null,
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
  if (options.planFingerprint !== null) {
    assert(options.apply, '--plan-fingerprint is only valid with --apply.');
    assert(
      typeof options.planFingerprint === 'string' &&
        FINGERPRINT_PATTERN.test(options.planFingerprint),
      '--plan-fingerprint must be the 64-character lowercase hex fingerprint printed by --live.',
    );
  }
  assert(
    !options.apply || options.planFingerprint !== null,
    '--apply requires --plan-fingerprint from the reviewed --live reconciliation.',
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
    '  --live                               Read-only live reconciliation with exact changes, verification and fingerprint',
    '  --apply                              Re-read live state and apply only when it matches the reviewed plan fingerprint',
    '  --plan-fingerprint <sha256>          Exact fingerprint printed by the reviewed --live reconciliation',
    '  --workspace-root <path>              Workspace root (default: cwd)',
    '  --authorize-provider-permissions     Include target-RG provider roles for provisioning',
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
      canonicalJson(uniqueSorted(entry.permissions.rbacActions)) ===
        canonicalJson(expected),
      `Identity matrix entries for '${operation}' disagree on RBAC actions.`,
    );
  }
  return [...entries[0].permissions.rbacActions];
}

function roleDescription(role) {
  return PROVIDER_ROLE_KINDS.has(role.kind)
    ? `Scoped provisioning provider writes for ${role.scope}`
    : MANAGED_ROLE_DESCRIPTION;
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
      description: roleDescription({
        kind: appSet.kind,
        scope,
      }),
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
    description: roleDescription({ kind: dnsSet.kind, scope: dnsScope }),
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
  const provisioningEntry = matrix.find(
    (entry) =>
      entry.app === 'infrastructure' && entry.operation === 'provisioning',
  );
  assert(
    provisioningEntry?.identityName === PROVISIONING_APP_DISPLAY_NAME,
    `Provisioning identity '${PROVISIONING_APP_DISPLAY_NAME}' does not match the canonical identity matrix.`,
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
      description: MANAGED_ROLE_DESCRIPTION,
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
  assert(
    role.description === roleDescription(role),
    `Role definition '${role.roleName}' must use the canonical managed description.`,
  );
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

function normalizeStringArray(value, label) {
  assert(Array.isArray(value), `${label} must be an array.`);
  for (const item of value) {
    assert(
      typeof item === 'string' && item.length > 0,
      `${label} must contain non-empty strings.`,
    );
  }
  return [...value];
}

function normalizePermissionBlock(raw, label) {
  assert(
    raw && typeof raw === 'object' && !Array.isArray(raw),
    `${label} must be an object.`,
  );
  const actions = normalizeStringArray(raw.actions, `${label}.actions`);
  const normalizeOptional = (field) =>
    raw[field] === undefined
      ? []
      : normalizeStringArray(raw[field], `${label}.${field}`);
  return {
    actions: [...actions].sort((left, right) => left.localeCompare(right)),
    notActions: normalizeOptional('notActions').sort((left, right) =>
      left.localeCompare(right),
    ),
    dataActions: normalizeOptional('dataActions').sort((left, right) =>
      left.localeCompare(right),
    ),
    notDataActions: normalizeOptional('notDataActions').sort((left, right) =>
      left.localeCompare(right),
    ),
  };
}

function normalizePermissionBlocks(blocks, label) {
  assert(
    Array.isArray(blocks) && blocks.length > 0,
    `${label} must contain at least one permission block.`,
  );
  return blocks
    .map((block, index) =>
      normalizePermissionBlock(block, `${label}[${index}]`),
    )
    .sort((left, right) =>
      canonicalJson(left).localeCompare(canonicalJson(right)),
    );
}

function canonicalPermissionBlocks(role) {
  return [
    {
      actions: uniqueSorted(role.actions),
      notActions: [],
      dataActions: [],
      notDataActions: [],
    },
  ];
}

function permissionsEqual(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

function permissionDiff(current, proposed) {
  const diff = {
    blocks: { current: current.length, proposed: proposed.length },
  };
  for (const field of PERMISSION_FIELDS) {
    const currentSet = new Set(current.flatMap((block) => block[field]));
    const proposedSet = new Set(proposed.flatMap((block) => block[field]));
    diff[field] = {
      added: uniqueSorted(
        [...proposedSet].filter((item) => !currentSet.has(item)),
      ),
      removed: uniqueSorted(
        [...currentSet].filter((item) => !proposedSet.has(item)),
      ),
    };
  }
  return diff;
}

function normalizeRoleDefinition(raw) {
  assert(
    raw && typeof raw === 'object' && !Array.isArray(raw),
    'Azure returned a malformed custom role definition.',
  );
  assertGuid(raw.name, 'Azure role definition name');
  assert(
    typeof raw.roleName === 'string' && raw.roleName.length > 0,
    'Azure returned a role definition without roleName.',
  );
  assert(
    raw.type === ROLE_DEFINITION_TYPE,
    `Azure returned role definition with unexpected type '${String(raw.type)}'.`,
  );
  assert(
    raw.roleType === CUSTOM_ROLE_TYPE || raw.roleType === BUILT_IN_ROLE_TYPE,
    `Azure returned role definition with unexpected roleType '${String(raw.roleType)}'.`,
  );
  assert(
    typeof raw.id === 'string' && raw.id.length > 0,
    'Azure returned role definition without an immutable id.',
  );
  const idMatch =
    /^\/subscriptions\/([^/]+)\/providers\/Microsoft\.Authorization\/roleDefinitions\/([^/]+)$/i.exec(
      raw.id,
    );
  assert(
    idMatch &&
      GUID_PATTERN.test(idMatch[2]) &&
      normalize(idMatch[2]) === normalize(raw.name),
    `Azure returned role definition with mismatched immutable id '${raw.id}'.`,
  );
  assert(
    typeof raw.description === 'string',
    'Azure returned role definition without a description.',
  );
  return {
    id: raw.id,
    idSubscription: idMatch[1],
    name: raw.name,
    roleName: raw.roleName,
    roleType: raw.roleType,
    isCustom: raw.roleType === CUSTOM_ROLE_TYPE,
    description: raw.description,
    permissionBlocks: normalizePermissionBlocks(
      raw.permissions,
      'Azure role definition permissions',
    ),
    assignableScopes: normalizeStringArray(
      raw.assignableScopes,
      'Azure role definition assignableScopes',
    ),
  };
}

function loadCustomRoleDefinitions({ subscriptionId, runAz }) {
  const raw = runAzJson(
    runAz,
    [
      'role',
      'definition',
      'list',
      '--custom-role-only',
      'true',
      '--subscription',
      subscriptionId,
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
    assert(
      definition.isCustom,
      `Azure custom role definition lookup returned non-custom role '${definition.roleName}' (roleType '${definition.roleType}'); refusing to reconcile.`,
    );
    assert(
      normalize(definition.idSubscription) === normalize(subscriptionId),
      `Azure role definition '${definition.roleName}' belongs to subscription '${definition.idSubscription}', expected '${subscriptionId}'.`,
    );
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
  const account = validateAzureAccount({
    account: {
      subscriptionId: raw?.id ?? raw?.subscriptionId ?? null,
      tenantId: raw?.tenantId ?? null,
      name: raw?.name ?? null,
    },
    subscriptionId,
    tenantId,
  });
  const active = runAzJson(
    runAz,
    ['account', 'show', '--output', 'json'],
    'Azure active tenant validation',
  );
  assert(
    normalize(active?.tenantId) === normalize(tenantId),
    `Azure CLI active tenant '${String(active?.tenantId)}' does not match expected tenant '${tenantId}'; directory operations are not bound to the expected tenant.`,
  );
  return account;
}

function resolveExistingRole({ role, existing }) {
  assert(
    existing.isCustom,
    `Existing role definition '${role.roleName}' is not a custom role; refusing to modify an unrelated role.`,
  );
  assert(
    existing.assignableScopes.length === 1 &&
      normalize(existing.assignableScopes[0]) === normalize(role.scope),
    `Existing role definition '${role.roleName}' assignable scopes ${JSON.stringify(existing.assignableScopes)} conflict with expected '${role.scope}'; refusing to modify an unrelated role.`,
  );
  const ownedByGuid =
    normalize(existing.name) === normalize(role.deterministicGuid);
  const ownedByDescription =
    existing.description === role.description && role.description.length > 0;
  assert(
    ownedByGuid || ownedByDescription,
    `Existing role definition '${role.roleName}' has no verified managed ownership (immutable id '${existing.name}' is not canonical and its description does not match the managed marker); refusing to modify an unowned role.`,
  );
  const proposedPermissions = canonicalPermissionBlocks(role);
  const operation = permissionsEqual(
    existing.permissionBlocks,
    proposedPermissions,
  )
    ? 'no-op'
    : 'update';
  return {
    role,
    guid: existing.name,
    operation,
    ownership: ownedByGuid ? 'deterministic-id' : 'adopted-managed-description',
    adopted: !ownedByGuid,
    currentPermissions: existing.permissionBlocks,
    proposedPermissions,
    permissionDiff:
      operation === 'update'
        ? permissionDiff(existing.permissionBlocks, proposedPermissions)
        : null,
  };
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
      resolutions.push(
        resolveExistingRole({ role, existing: matchingName[0] }),
      );
      continue;
    }
    resolutions.push({
      role,
      guid: role.deterministicGuid,
      operation: 'create',
      ownership: 'new-deterministic-id',
      adopted: false,
      currentPermissions: [],
      proposedPermissions: canonicalPermissionBlocks(role),
      permissionDiff: null,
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

function assertArrayOfObjects(value, label) {
  assert(Array.isArray(value), `${label} must be an array.`);
  for (const entry of value) {
    assert(
      entry && typeof entry === 'object' && !Array.isArray(entry),
      `${label} must contain objects.`,
    );
  }
  return value;
}

function resolveExpectedIdentity({ entry, runAz }) {
  const appsRaw = runAzJson(
    runAz,
    [
      'ad',
      'app',
      'list',
      '--display-name',
      entry.identityName,
      '--query',
      '[].{id:id,appId:appId,displayName:displayName}',
      '--output',
      'json',
    ],
    `Entra app registration lookup for '${entry.identityName}'`,
  );
  const apps = assertArrayOfObjects(
    appsRaw,
    `Entra app registration lookup for '${entry.identityName}'`,
  ).filter((app) => app.displayName === entry.identityName);
  assert(
    apps.length > 0,
    `Entra app registration '${entry.identityName}' not found.`,
  );
  assert(
    apps.length === 1,
    `Multiple Entra app registrations found for '${entry.identityName}'; refusing ambiguous identity resolution.`,
  );
  const app = apps[0];
  assertGuid(
    app.id,
    `Entra app registration '${entry.identityName}' object id`,
  );
  assertGuid(app.appId, `Entra app registration '${entry.identityName}' appId`);
  const servicePrincipalsRaw = runAzJson(
    runAz,
    [
      'ad',
      'sp',
      'list',
      '--filter',
      `appId eq '${app.appId}'`,
      '--query',
      '[].{id:id,appId:appId,displayName:displayName}',
      '--output',
      'json',
    ],
    `Service principal lookup for '${entry.identityName}'`,
  );
  const servicePrincipals = assertArrayOfObjects(
    servicePrincipalsRaw,
    `Service principal lookup for '${entry.identityName}'`,
  ).filter((principal) => normalize(principal.appId) === normalize(app.appId));
  assert(
    servicePrincipals.length > 0,
    `Service principal for '${entry.identityName}' not found.`,
  );
  assert(
    servicePrincipals.length === 1,
    `Multiple service principals found for '${entry.identityName}'; refusing ambiguous identity resolution.`,
  );
  const principal = servicePrincipals[0];
  assertGuid(
    principal.id,
    `Service principal for '${entry.identityName}' principal id`,
  );
  assert(
    principal.displayName === entry.identityName,
    `Service principal '${principal.id}' displayName '${String(principal.displayName)}' does not match expected '${entry.identityName}'.`,
  );
  const credentialsRaw = runAzJson(
    runAz,
    [
      'ad',
      'app',
      'federated-credential',
      'list',
      '--id',
      app.id,
      '--output',
      'json',
    ],
    `Federated credential lookup for '${entry.identityName}'`,
  );
  const credentials = assertArrayOfObjects(
    credentialsRaw,
    `Federated credential lookup for '${entry.identityName}'`,
  ).map((credential) => ({
    name: credential.name,
    issuer: credential.issuer,
    subject: credential.subject,
    audiences: normalizeStringArray(
      credential.audiences,
      `Federated credential audiences for '${entry.identityName}'`,
    ),
  }));
  const exactMatches = credentials.filter(
    (credential) =>
      credential.issuer === entry.issuer &&
      credential.subject === entry.oidcSubject &&
      credential.audiences.length === 1 &&
      credential.audiences[0] === entry.audience,
  );
  assert(
    exactMatches.length === 1,
    `Identity '${entry.identityName}' must have exactly one exact OIDC federated credential for subject '${entry.oidcSubject}', issuer '${entry.issuer}' and audience '${entry.audience}'; found ${exactMatches.length}.`,
  );
  assert(
    credentials.length === 1,
    `Identity '${entry.identityName}' has ${credentials.length} federated credentials; refusing ambiguous or extra OIDC federation.`,
  );
  return {
    environment: entry.environment,
    identityName: entry.identityName,
    appObjectId: app.id,
    appId: app.appId,
    principalId: principal.id,
    oidcSubject: entry.oidcSubject,
    issuer: entry.issuer,
    audience: entry.audience,
  };
}

function resolveMatrixIdentities({ matrix, runAz }) {
  return matrix
    .map((entry) => resolveExpectedIdentity({ entry, runAz }))
    .sort((left, right) => left.environment.localeCompare(right.environment));
}

function extractAssignmentGuid(assignmentId) {
  const match =
    /\/providers\/Microsoft\.Authorization\/roleAssignments\/([^/]+)$/i.exec(
      String(assignmentId ?? ''),
    );
  assert(
    match && GUID_PATTERN.test(match[1]),
    `Role assignment references an invalid immutable assignment id '${String(assignmentId)}'.`,
  );
  return match[1];
}

function loadRoleAssignments({ subscriptionId, runAz }) {
  const raw = runAzJson(
    runAz,
    [
      'role',
      'assignment',
      'list',
      '--all',
      '--include-inherited',
      '--subscription',
      subscriptionId,
      '--query',
      '[].{id:id,principalId:principalId,roleDefinitionId:roleDefinitionId,roleDefinitionName:roleDefinitionName,scope:scope}',
      '--output',
      'json',
    ],
    'Azure role assignment lookup',
  );
  const entries = assertArrayOfObjects(raw, 'Azure role assignment lookup');
  const seenAssignmentIds = new Set();
  return entries.map((entry) => {
    assert(
      typeof entry.id === 'string' &&
        entry.id.length > 0 &&
        typeof entry.principalId === 'string' &&
        GUID_PATTERN.test(entry.principalId) &&
        typeof entry.roleDefinitionId === 'string' &&
        entry.roleDefinitionId.length > 0 &&
        typeof entry.scope === 'string' &&
        entry.scope.length > 0 &&
        entry.scope.startsWith('/') &&
        (entry.roleDefinitionName === undefined ||
          entry.roleDefinitionName === null ||
          typeof entry.roleDefinitionName === 'string'),
      'Azure returned a malformed role assignment.',
    );
    const assignmentGuid = extractAssignmentGuid(entry.id);
    const roleDefinitionGuid = extractRoleDefinitionGuid(
      entry.roleDefinitionId,
    );
    const normalizedId = normalize(entry.id);
    assert(
      !seenAssignmentIds.has(normalizedId),
      `Duplicate immutable role assignment id '${entry.id}' returned by Azure; assignment inventory is incomplete or ambiguous.`,
    );
    seenAssignmentIds.add(normalizedId);
    return {
      ...entry,
      roleDefinitionName:
        typeof entry.roleDefinitionName === 'string'
          ? entry.roleDefinitionName
          : null,
      assignmentGuid,
      roleDefinitionGuid,
    };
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

function trimTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') {
    end -= 1;
  }
  return value.slice(0, end);
}

function scopeInheritsTarget(ancestorScope, targetScope) {
  const ancestor = trimTrailingSlashes(normalize(ancestorScope));
  const target = trimTrailingSlashes(normalize(targetScope));
  if (ancestor === '') {
    return true;
  }
  return target === ancestor || target.startsWith(`${ancestor}/`);
}

function buildExpectedAssignmentsByRole({
  plan,
  matrix,
  identities,
  subscriptionId,
}) {
  const identityByEnvironment = new Map(
    identities.map((identity) => [identity.environment, identity]),
  );
  const expectedByRole = new Map(
    plan.roleDefinitions.map((role) => [role.roleName, []]),
  );
  const appRoleName = (operation) => `PJ Nx CD SWA ${operation} v1`;
  const infraRoleName = (operation) =>
    `PJ Nx Infra ${operation} ${subscriptionId.slice(0, 8)} v1`;
  const addExpected = (roleName, identity, scope) => {
    assert(
      expectedByRole.has(roleName),
      `Identity matrix references unplanned RBAC role '${roleName}'.`,
    );
    expectedByRole.get(roleName).push({
      roleName,
      identityName: identity.identityName,
      environment: identity.environment,
      principalId: identity.principalId,
      scope,
    });
  };
  for (const entry of matrix) {
    const identity = identityByEnvironment.get(entry.environment);
    assert(
      identity,
      `Missing resolved identity for environment '${entry.environment}'.`,
    );
    if (entry.app === 'infrastructure') {
      if (entry.operation === 'what-if' || entry.operation === 'provisioning') {
        addExpected(
          infraRoleName(entry.operation),
          identity,
          `/subscriptions/${subscriptionId}`,
        );
      }
      continue;
    }
    if (
      entry.operation === 'preview' ||
      entry.operation === 'cleanup' ||
      entry.operation === 'production'
    ) {
      addExpected(
        appRoleName(entry.operation),
        identity,
        `/subscriptions/${subscriptionId}/resourceGroups/${entry.resource.resourceGroup}/providers/Microsoft.Web/staticSites/${entry.resource.swaName}`,
      );
    }
  }
  const provisioningEntry = matrix.find(
    (entry) =>
      entry.app === 'infrastructure' && entry.operation === 'provisioning',
  );
  assert(provisioningEntry, 'Missing provisioning identity matrix entry.');
  const provisioningIdentity = identityByEnvironment.get(
    provisioningEntry.environment,
  );
  for (const assignment of plan.roleAssignments) {
    addExpected(assignment.roleName, provisioningIdentity, assignment.scope);
  }
  return expectedByRole;
}

function expectedRoleTargetForMatrixEntry(entry, subscriptionId) {
  if (entry.app === 'infrastructure') {
    if (entry.operation === 'what-if' || entry.operation === 'provisioning') {
      return {
        roleName: `PJ Nx Infra ${entry.operation} ${subscriptionId.slice(0, 8)} v1`,
        scope: `/subscriptions/${subscriptionId}`,
      };
    }
    return null;
  }
  if (
    entry.operation === 'preview' ||
    entry.operation === 'cleanup' ||
    entry.operation === 'production'
  ) {
    return {
      roleName: `PJ Nx CD SWA ${entry.operation} v1`,
      scope: `/subscriptions/${subscriptionId}/resourceGroups/${entry.resource.resourceGroup}/providers/Microsoft.Web/staticSites/${entry.resource.swaName}`,
    };
  }
  return null;
}

function buildMandatoryExpectedAssignments({
  matrix,
  identities,
  resolutions,
  subscriptionId,
}) {
  const identityByEnvironment = new Map(
    identities.map((identity) => [identity.environment, identity]),
  );
  const resolutionByName = new Map(
    resolutions.map((resolution) => [resolution.role.roleName, resolution]),
  );
  return matrix.map((entry) => {
    const target = expectedRoleTargetForMatrixEntry(entry, subscriptionId);
    assert(
      target,
      `Identity matrix entry '${entry.environment}' has no mandatory managed RBAC assignment mapping; refusing incomplete assignment inventory.`,
    );
    const identity = identityByEnvironment.get(entry.environment);
    assert(
      identity,
      `Missing resolved identity for environment '${entry.environment}'.`,
    );
    const resolution = resolutionByName.get(target.roleName);
    assert(
      resolution,
      `Identity matrix references unplanned mandatory RBAC role '${target.roleName}'.`,
    );
    return {
      category: 'mandatory',
      authorization: 'mandatory',
      environment: entry.environment,
      identityName: identity.identityName,
      roleName: target.roleName,
      roleDefinitionGuid: resolution.guid,
      roleDefinitionId: roleDefinitionPath(subscriptionId, resolution.guid),
      principalId: identity.principalId,
      scope: target.scope,
      roleExists: resolution.operation !== 'create',
    };
  });
}

function validateOptionalProviderRoleDefinition({ role, definitions }) {
  const matchingName = definitions.filter(
    (definition) => definition.roleName === role.roleName,
  );
  assert(
    matchingName.length <= 1,
    `Duplicate custom role definitions found for optional provisioning role '${role.roleName}'; refusing ambiguous RBAC inventory.`,
  );
  const matchingGuid = definitions.filter(
    (definition) =>
      normalize(definition.name) === normalize(role.deterministicGuid),
  );
  for (const definition of matchingGuid) {
    assert(
      definition.roleName === role.roleName,
      `Deterministic optional provisioning role id '${role.deterministicGuid}' is already used by unrelated role '${definition.roleName}'.`,
    );
  }
  if (matchingName.length === 0) {
    return {
      roleDefinitionGuid: role.deterministicGuid,
      roleExists: false,
    };
  }
  const existing = matchingName[0];
  assert(
    existing.isCustom,
    `Optional provisioning role '${role.roleName}' is not a custom role; refusing unauthorized RBAC inventory.`,
  );
  assert(
    existing.assignableScopes.length === 1 &&
      normalize(existing.assignableScopes[0]) === normalize(role.scope),
    `Optional provisioning role '${role.roleName}' assignable scopes ${JSON.stringify(existing.assignableScopes)} conflict with expected '${role.scope}'.`,
  );
  const ownedByGuid =
    normalize(existing.name) === normalize(role.deterministicGuid);
  const ownedByDescription =
    existing.description === role.description && role.description.length > 0;
  assert(
    ownedByGuid || ownedByDescription,
    `Optional provisioning role '${role.roleName}' has no verified managed ownership; refusing unauthorized RBAC inventory.`,
  );
  assert(
    permissionsEqual(
      existing.permissionBlocks,
      canonicalPermissionBlocks(role),
    ),
    `Optional provisioning role '${role.roleName}' permissions differ from the canonical least-privilege set; refusing unauthorized or drifted provisioning grant.`,
  );
  return {
    roleDefinitionGuid: existing.name,
    roleExists: true,
  };
}

function buildOptionalExpectedAssignments({
  config,
  matrix,
  plan,
  identities,
  resolutions,
  definitions,
  subscriptionId,
}) {
  const providerRoles = buildProviderRoleDefinitions({
    config,
    matrix,
    subscriptionId,
  });
  const provisioningEntry = matrix.find(
    (entry) =>
      entry.app === 'infrastructure' && entry.operation === 'provisioning',
  );
  assert(provisioningEntry, 'Missing provisioning identity matrix entry.');
  const provisioningIdentity = identities.find(
    (identity) => identity.environment === provisioningEntry.environment,
  );
  assert(
    provisioningIdentity,
    'Missing resolved provisioning identity for optional RBAC inventory.',
  );
  const resolutionByName = new Map(
    resolutions.map((resolution) => [resolution.role.roleName, resolution]),
  );
  return providerRoles.map((role) => {
    let roleDefinitionGuid;
    let roleExists;
    let authorization;
    if (plan.authorizeProviderPermissions) {
      const resolution = resolutionByName.get(role.roleName);
      assert(
        resolution,
        `Missing planned optional provisioning role '${role.roleName}'.`,
      );
      roleDefinitionGuid = resolution.guid;
      roleExists = resolution.operation !== 'create';
      authorization = 'explicitly-authorized-optional';
    } else {
      const optionalDefinition = validateOptionalProviderRoleDefinition({
        role,
        definitions,
      });
      roleDefinitionGuid = optionalDefinition.roleDefinitionGuid;
      roleExists = optionalDefinition.roleExists;
      authorization = 'existing-canonical-optional';
    }
    return {
      category: 'optional',
      authorization,
      environment: provisioningIdentity.environment,
      identityName: provisioningIdentity.identityName,
      roleName: role.roleName,
      roleDefinitionGuid,
      roleDefinitionId: roleDefinitionPath(subscriptionId, roleDefinitionGuid),
      principalId: provisioningIdentity.principalId,
      scope: role.scope,
      roleExists,
    };
  });
}

function assignmentInventoryKey(entry) {
  return `${normalize(entry.principalId)}|${normalize(entry.roleDefinitionGuid)}|${normalize(entry.scope)}`;
}

function unexpectedAssignmentError({
  assignment,
  managedPrincipalIds,
  managedRoleIds,
  expectedEntries,
}) {
  const principalManaged = managedPrincipalIds.has(
    normalize(assignment.principalId),
  );
  const roleManaged = managedRoleIds.has(
    normalize(assignment.roleDefinitionGuid),
  );
  let detail;
  if (principalManaged && !roleManaged) {
    detail = `additional role for managed identity '${assignment.principalId}'`;
  } else if (!principalManaged && roleManaged) {
    detail = `unexpected principal on managed role '${assignment.roleDefinitionGuid}'`;
  } else {
    detail = `unexpected role/scope combination for managed identity '${assignment.principalId}' and role '${assignment.roleDefinitionGuid}'`;
  }
  const inherited =
    !normalize(assignment.scope).startsWith('/subscriptions/') ||
    expectedEntries.some(
      (entry) =>
        normalize(entry.scope) !== normalize(assignment.scope) &&
        scopeInheritsTarget(assignment.scope, entry.scope),
    );
  const roleLabel =
    assignment.roleDefinitionName ??
    `roleDefinitions/${assignment.roleDefinitionGuid}`;
  return `Azure returned unexpected assignment '${assignment.id}' (${roleLabel}) as ${detail} on scope '${assignment.scope}'${inherited ? ' (inherited/broader scope)' : ''}; refusing unauthorized, cross-app, token-read or privileged RBAC grant.`;
}

function validateExistingAssignments({
  config,
  plan,
  matrix,
  identities,
  resolutions,
  definitions,
  roleAssignments,
  subscriptionId,
}) {
  const mandatoryExpected = buildMandatoryExpectedAssignments({
    matrix,
    identities,
    resolutions,
    subscriptionId,
  });
  const optionalExpected = buildOptionalExpectedAssignments({
    config,
    matrix,
    plan,
    identities,
    resolutions,
    definitions,
    subscriptionId,
  });
  const expectedEntries = [...mandatoryExpected, ...optionalExpected];
  const expectedByKey = new Map();
  for (const entry of expectedEntries) {
    const key = assignmentInventoryKey(entry);
    assert(
      !expectedByKey.has(key),
      `Duplicate expected RBAC assignment inventory entry '${key}'.`,
    );
    expectedByKey.set(key, entry);
  }
  const matchesByKey = new Map(
    expectedEntries.map((entry) => [assignmentInventoryKey(entry), []]),
  );
  const managedPrincipalIds = new Set(
    identities.map((identity) => normalize(identity.principalId)),
  );
  const managedRoleIds = new Set(
    expectedEntries.map((entry) => normalize(entry.roleDefinitionGuid)),
  );
  const unexpectedAssignments = [];
  for (const assignment of roleAssignments) {
    const key = assignmentInventoryKey(assignment);
    if (matchesByKey.has(key)) {
      matchesByKey.get(key).push(assignment);
    } else if (
      managedPrincipalIds.has(normalize(assignment.principalId)) ||
      managedRoleIds.has(normalize(assignment.roleDefinitionGuid))
    ) {
      unexpectedAssignments.push(assignment);
    }
  }
  for (const entry of expectedEntries) {
    const key = assignmentInventoryKey(entry);
    const matches = matchesByKey.get(key);
    assert(
      matches.length <= 1,
      `Duplicate existing role assignments for '${entry.roleName}' and principal '${entry.principalId}' on '${entry.scope}'; refusing ambiguous assignment state.`,
    );
    if (matches.length === 1 && !entry.roleExists) {
      const assignment = matches[0];
      throw new Error(
        `Azure returned unexpected assignment '${assignment.id}' referencing role '${entry.roleName}' (${entry.roleDefinitionGuid}) on '${entry.scope}' while the immutable role definition is absent; refusing incomplete RBAC inventory.`,
      );
    }
  }
  if (unexpectedAssignments.length > 0) {
    unexpectedAssignments.sort((left, right) =>
      left.id.localeCompare(right.id),
    );
    throw new Error(
      unexpectedAssignmentError({
        assignment: unexpectedAssignments[0],
        managedPrincipalIds,
        managedRoleIds,
        expectedEntries,
      }),
    );
  }
  const missingMandatory = mandatoryExpected.filter(
    (entry) => matchesByKey.get(assignmentInventoryKey(entry)).length === 0,
  );
  assert(
    missingMandatory.length === 0,
    `Missing mandatory RBAC assignment(s) (${missingMandatory
      .map(
        (entry) =>
          `${entry.identityName} -> ${entry.roleName} at ${entry.scope}`,
      )
      .join(
        '; ',
      )}); assignment inventory is incomplete and will not be repaired automatically.`,
  );
  const assignmentInventory = expectedEntries
    .filter(
      (entry) => matchesByKey.get(assignmentInventoryKey(entry)).length === 1,
    )
    .map((entry) => {
      const assignment = matchesByKey.get(assignmentInventoryKey(entry))[0];
      return {
        category: entry.category,
        authorization: entry.authorization,
        environment: entry.environment,
        identityName: entry.identityName,
        roleName: entry.roleName,
        roleDefinitionGuid: entry.roleDefinitionGuid,
        roleDefinitionId: entry.roleDefinitionId,
        principalId: entry.principalId,
        scope: entry.scope,
        assignmentId: assignment.id,
        assignmentGuid: assignment.assignmentGuid,
        inherited: false,
      };
    })
    .sort((left, right) =>
      `${left.category}|${left.environment}|${left.roleName}|${normalize(left.scope)}`.localeCompare(
        `${right.category}|${right.environment}|${right.roleName}|${normalize(right.scope)}`,
      ),
    );
  const mandatoryInventory = assignmentInventory.filter(
    (entry) => entry.category === 'mandatory',
  );
  assert(
    mandatoryInventory.length === matrix.length &&
      new Set(mandatoryInventory.map((entry) => entry.environment)).size ===
        matrix.length,
    'Verified mandatory RBAC assignment inventory is incomplete; refusing reconciliation.',
  );
  return { assignmentInventory };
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
      identityName: resolution.role.kind
        ? PROVISIONING_APP_DISPLAY_NAME
        : resolution.role.roleName,
      assignmentId: matches[0]?.id ?? null,
    };
  });
}

function collectAffectedAssignments({
  resolutions,
  roleAssignments,
  expectedByRole,
}) {
  const affected = [];
  for (const resolution of resolutions) {
    if (resolution.operation !== 'update') {
      continue;
    }
    const expected = expectedByRole.get(resolution.role.roleName) ?? [];
    const matches = roleAssignments.filter(
      (assignment) =>
        normalize(extractRoleDefinitionGuid(assignment.roleDefinitionId)) ===
        normalize(resolution.guid),
    );
    for (const assignment of matches) {
      assert(
        !FAMILY_QUEST_TARGET_PATTERN.test(assignment.scope),
        `Role definition '${resolution.role.roleName}' has an existing assignment on Family Quest scope '${assignment.scope}'; refusing to update a role that would affect Family Quest.`,
      );
      const match = expected.find(
        (entry) =>
          normalize(entry.principalId) === normalize(assignment.principalId) &&
          normalize(entry.scope) === normalize(assignment.scope),
      );
      affected.push({
        roleName: resolution.role.roleName,
        roleDefinitionId: roleDefinitionPath(
          resolution.role.scope.startsWith('/subscriptions/')
            ? resolution.role.scope.split('/')[2]
            : '',
          resolution.guid,
        ),
        roleDefinitionGuid: resolution.guid,
        assignmentId: assignment.id,
        principalId: assignment.principalId,
        identityName: match?.identityName ?? null,
        environment: match?.environment ?? null,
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

function validateRolePermissionFields(change) {
  assert(
    Array.isArray(change.proposedPermissions),
    `Role change '${change.roleName}' requires proposed permissions.`,
  );
  const normalizedProposed = normalizePermissionBlocks(
    change.proposedPermissions,
    `Role change '${change.roleName}' proposedPermissions`,
  );
  assert(
    permissionsEqual(normalizedProposed, change.proposedPermissions),
    `Role change '${change.roleName}' proposedPermissions must be normalized.`,
  );
  if (change.operation === 'create') {
    assert(
      Array.isArray(change.currentPermissions) &&
        change.currentPermissions.length === 0,
      `New role change '${change.roleName}' must not have current permissions.`,
    );
    return;
  }
  assert(
    Array.isArray(change.currentPermissions) &&
      change.currentPermissions.length > 0,
    `Role change '${change.roleName}' requires current permissions.`,
  );
  const normalizedCurrent = normalizePermissionBlocks(
    change.currentPermissions,
    `Role change '${change.roleName}' currentPermissions`,
  );
  assert(
    permissionsEqual(normalizedCurrent, change.currentPermissions),
    `Role change '${change.roleName}' currentPermissions must be normalized.`,
  );
  const equal = permissionsEqual(normalizedCurrent, normalizedProposed);
  if (change.operation === 'no-op') {
    assert(
      equal,
      `No-op role change '${change.roleName}' must have identical permissions.`,
    );
    return;
  }
  assert(
    !equal,
    `Update role change '${change.roleName}' must differ from current permissions.`,
  );
  assert(
    change.permissionDiff &&
      permissionsEqual(
        change.permissionDiff,
        permissionDiff(normalizedCurrent, normalizedProposed),
      ),
    `Update role change '${change.roleName}' requires an exact permission diff.`,
  );
}

function validateInventoryEntry({
  entry,
  reconciliation,
  identityByEnvironment,
  inventoryAssignmentIds,
  inventoryKeys,
  mandatoryInventoryEnvironments,
}) {
  assert(
    entry &&
      typeof entry === 'object' &&
      ['mandatory', 'optional'].includes(entry.category),
    'RBAC assignment inventory entry has an unsupported category.',
  );
  const allowedAuthorizations =
    entry.category === 'mandatory'
      ? ['mandatory']
      : ['explicitly-authorized-optional', 'existing-canonical-optional'];
  assert(
    allowedAuthorizations.includes(entry.authorization),
    `RBAC assignment inventory entry '${String(entry.roleName)}' has an invalid authorization category.`,
  );
  assert(
    typeof entry.environment === 'string' &&
      entry.environment.length > 0 &&
      typeof entry.identityName === 'string' &&
      entry.identityName.length > 0 &&
      typeof entry.roleName === 'string' &&
      entry.roleName.length > 0 &&
      typeof entry.scope === 'string' &&
      entry.scope.startsWith('/'),
    'RBAC assignment inventory entry is malformed.',
  );
  const identity = identityByEnvironment.get(entry.environment);
  assert(
    identity &&
      identity.identityName === entry.identityName &&
      normalize(identity.principalId) === normalize(entry.principalId),
    `RBAC assignment inventory entry '${entry.environment}' does not match its resolved identity.`,
  );
  assertGuid(
    entry.principalId,
    `Assignment inventory principal id for '${entry.environment}'`,
  );
  assertGuid(
    entry.roleDefinitionGuid,
    `Assignment inventory role definition id for '${entry.environment}'`,
  );
  assertGuid(
    entry.assignmentGuid,
    `Assignment inventory immutable assignment id for '${entry.environment}'`,
  );
  assert(
    normalize(extractAssignmentGuid(entry.assignmentId)) ===
      normalize(entry.assignmentGuid),
    `Assignment inventory immutable assignment id '${entry.assignmentId}' is inconsistent.`,
  );
  assert(
    normalize(entry.roleDefinitionId) ===
      normalize(
        roleDefinitionPath(
          reconciliation.plan.subscriptionId,
          entry.roleDefinitionGuid,
        ),
      ),
    `Assignment inventory role definition id for '${entry.roleName}' is invalid.`,
  );
  const assignmentIdKey = normalize(entry.assignmentId);
  assert(
    !inventoryAssignmentIds.has(assignmentIdKey),
    `Duplicate immutable assignment id '${entry.assignmentId}' in RBAC inventory.`,
  );
  inventoryAssignmentIds.add(assignmentIdKey);
  const inventoryKey = assignmentInventoryKey(entry);
  assert(
    !inventoryKeys.has(inventoryKey),
    `Duplicate assignment inventory entry for '${entry.roleName}' on '${entry.scope}'.`,
  );
  inventoryKeys.add(inventoryKey);
  if (entry.category === 'mandatory') {
    assert(
      !mandatoryInventoryEnvironments.has(entry.environment),
      `Duplicate mandatory inventory entry for '${entry.environment}'.`,
    );
    mandatoryInventoryEnvironments.add(entry.environment);
  }
}

function validateAssignmentInventory({
  reconciliation,
  identityByEnvironment,
}) {
  assert(
    reconciliation.assignmentInventoryComplete === true,
    'RBAC reconciliation assignment inventory must be complete.',
  );
  assert(
    reconciliation.inheritedAssignmentsConsidered === true,
    'RBAC reconciliation must account for inherited assignments.',
  );
  assert(
    Array.isArray(reconciliation.assignmentInventory),
    'RBAC reconciliation must include verified managed assignment inventory.',
  );
  const inventoryAssignmentIds = new Set();
  const inventoryKeys = new Set();
  const mandatoryInventoryEnvironments = new Set();
  for (const entry of reconciliation.assignmentInventory) {
    validateInventoryEntry({
      entry,
      reconciliation,
      identityByEnvironment,
      inventoryAssignmentIds,
      inventoryKeys,
      mandatoryInventoryEnvironments,
    });
  }
  assert(
    mandatoryInventoryEnvironments.size === reconciliation.identities.length &&
      reconciliation.identities.every((identity) =>
        mandatoryInventoryEnvironments.has(identity.environment),
      ),
    'Verified mandatory RBAC assignment inventory must cover every resolved identity.',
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
    Array.isArray(reconciliation.identities) &&
      reconciliation.identities.length > 0,
    'RBAC reconciliation must resolve matrix identities.',
  );
  const identityEnvironments = new Set();
  for (const identity of reconciliation.identities) {
    assert(
      typeof identity.environment === 'string' &&
        identity.environment.length > 0 &&
        typeof identity.identityName === 'string' &&
        identity.identityName.length > 0,
      'RBAC reconciliation identity is malformed.',
    );
    assert(
      !identityEnvironments.has(identity.environment),
      `Duplicate resolved identity environment '${identity.environment}'.`,
    );
    identityEnvironments.add(identity.environment);
    assertGuid(identity.appObjectId, 'Resolved app object id');
    assertGuid(identity.appId, 'Resolved app id');
    assertGuid(identity.principalId, 'Resolved principal id');
  }
  const identityByEnvironment = new Map(
    reconciliation.identities.map((identity) => [
      identity.environment,
      identity,
    ]),
  );
  validateAssignmentInventory({ reconciliation, identityByEnvironment });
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
    assertGuid(
      change.roleDefinitionGuid,
      `Role change '${change.roleName}' role definition id`,
    );
    const guid = normalize(change.roleDefinitionGuid);
    assert(
      !resolvedRoleDefinitionIds.has(guid),
      `Duplicate resolved role definition GUID '${change.roleDefinitionGuid}'.`,
    );
    resolvedRoleDefinitionIds.add(guid);
    assert(
      change.operation !== 'create' ||
        guid === normalize(planned.deterministicGuid),
      `New role change '${change.roleName}' must use the deterministic immutable id.`,
    );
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
        canonicalJson(uniqueSorted(change.actions)) ===
          canonicalJson(uniqueSorted(planned.actions)) &&
        permissionsEqual(
          change.proposedPermissions,
          canonicalPermissionBlocks(planned),
        ),
      `Role change '${change.roleName}' does not match the canonical plan.`,
    );
    validateRolePermissionFields(change);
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
    assertGuid(
      change.principalId,
      `RBAC assignment change '${change.roleName}' principal id`,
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
    assertGuid(
      assignment.principalId,
      `Affected assignment '${String(assignment.assignmentId)}' principal id`,
    );
  }
  assert(
    typeof reconciliation.planFingerprint === 'string' &&
      FINGERPRINT_PATTERN.test(reconciliation.planFingerprint) &&
      reconciliation.planFingerprint ===
        computeRbacPlanFingerprint(reconciliation),
    'RBAC reconciliation fingerprint does not match the exact reviewed plan.',
  );
  return { valid: true };
}

export function computeRbacPlanFingerprint(reconciliation) {
  const projection = {
    schemaVersion: reconciliation.schemaVersion,
    authorizeProviderPermissions: reconciliation.authorizeProviderPermissions,
    account: {
      subscriptionId: normalize(reconciliation.account?.subscriptionId),
      tenantId: normalize(reconciliation.account?.tenantId),
    },
    plan: {
      subscriptionId: normalize(reconciliation.plan.subscriptionId),
      tenantId: normalize(reconciliation.plan.tenantId),
      authorizeProviderPermissions:
        reconciliation.plan.authorizeProviderPermissions,
      roleDefinitions: reconciliation.plan.roleDefinitions
        .map((role) => ({
          roleName: role.roleName,
          scope: normalize(role.scope),
          actions: uniqueSorted(role.actions),
          deterministicGuid: normalize(role.deterministicGuid),
          description: role.description,
          kind: role.kind ?? null,
        }))
        .sort((left, right) => left.roleName.localeCompare(right.roleName)),
      roleAssignments: reconciliation.plan.roleAssignments
        .map((assignment) => ({
          roleName: assignment.roleName,
          scope: normalize(assignment.scope),
          assigneeDisplayName: assignment.assigneeDisplayName,
        }))
        .sort((left, right) => left.roleName.localeCompare(right.roleName)),
    },
    identities: [...(reconciliation.identities ?? [])]
      .map((identity) => ({
        environment: identity.environment,
        identityName: identity.identityName,
        appObjectId: normalize(identity.appObjectId),
        appId: normalize(identity.appId),
        principalId: normalize(identity.principalId),
        oidcSubject: identity.oidcSubject,
        issuer: identity.issuer,
        audience: identity.audience,
      }))
      .sort((left, right) => left.environment.localeCompare(right.environment)),
    assignmentInventoryComplete:
      reconciliation.assignmentInventoryComplete === true,
    inheritedAssignmentsConsidered:
      reconciliation.inheritedAssignmentsConsidered === true,
    assignmentInventory: [...(reconciliation.assignmentInventory ?? [])]
      .map((entry) => ({
        category: entry.category,
        authorization: entry.authorization,
        environment: entry.environment,
        identityName: entry.identityName,
        roleName: entry.roleName,
        roleDefinitionGuid: normalize(entry.roleDefinitionGuid),
        roleDefinitionId: normalize(entry.roleDefinitionId),
        principalId: normalize(entry.principalId),
        scope: normalize(entry.scope),
        assignmentId: normalize(entry.assignmentId),
        assignmentGuid: normalize(entry.assignmentGuid),
      }))
      .sort((left, right) =>
        `${left.category}|${left.environment}|${left.roleName}|${left.scope}|${left.assignmentId}`.localeCompare(
          `${right.category}|${right.environment}|${right.roleName}|${right.scope}|${right.assignmentId}`,
        ),
      ),
    roleChanges: [...reconciliation.roleChanges]
      .map((change) => ({
        operation: change.operation,
        roleName: change.roleName,
        roleDefinitionGuid: normalize(change.roleDefinitionGuid),
        roleDefinitionId: normalize(change.roleDefinitionId),
        scope: normalize(change.scope),
        actions: uniqueSorted(change.actions),
        proposedPermissions: change.proposedPermissions,
        currentPermissions: change.currentPermissions ?? [],
        permissionDiff: change.permissionDiff ?? null,
        ownership: change.ownership ?? null,
        kind: change.kind ?? null,
      }))
      .sort((left, right) => left.roleName.localeCompare(right.roleName)),
    assignmentChanges: [...reconciliation.assignmentChanges]
      .map((change) => ({
        operation: change.operation,
        roleName: change.roleName,
        roleDefinitionGuid: normalize(change.roleDefinitionGuid),
        roleDefinitionId: normalize(change.roleDefinitionId),
        scope: normalize(change.scope),
        assigneeDisplayName: change.assigneeDisplayName,
        principalId: normalize(change.principalId),
        assignmentId: change.assignmentId
          ? normalize(change.assignmentId)
          : null,
      }))
      .sort((left, right) =>
        `${left.roleName}|${left.scope}`.localeCompare(
          `${right.roleName}|${right.scope}`,
        ),
      ),
    affectedAssignments: [...reconciliation.affectedAssignments]
      .map((assignment) => ({
        roleName: assignment.roleName,
        roleDefinitionGuid: normalize(assignment.roleDefinitionGuid),
        assignmentId: normalize(assignment.assignmentId),
        principalId: normalize(assignment.principalId),
        identityName: assignment.identityName ?? null,
        environment: assignment.environment ?? null,
        scope: normalize(assignment.scope),
      }))
      .sort((left, right) =>
        `${left.roleName}|${left.assignmentId}`.localeCompare(
          `${right.roleName}|${right.assignmentId}`,
        ),
      ),
  };
  return createHash('sha256').update(canonicalJson(projection)).digest('hex');
}

export function createLiveRbacReconciliation({
  plan,
  runAz = defaultRunAz,
  workspaceRoot = process.cwd(),
}) {
  validateRbacPlan(plan);
  assert(
    plan.tenantId !== null,
    '--tenant <id> is required for read-only live reconciliation.',
  );
  const canonicalPlan = createRbacRemediationPlan({
    subscriptionId: plan.subscriptionId,
    tenantId: plan.tenantId,
    workspaceRoot,
    authorizeProviderPermissions: plan.authorizeProviderPermissions,
  });
  assert(
    canonicalJson(canonicalPlan) === canonicalJson(plan),
    'RBAC plan does not match the canonical identity matrix and deployment registry.',
  );
  const account = validateAzureTargetBeforeMutation({
    subscriptionId: plan.subscriptionId,
    tenantId: plan.tenantId,
    runAz,
  });
  const config = loadDeploymentConfig(workspaceRoot);
  const matrix = validateIdentityMatrix(config);
  const definitions = loadCustomRoleDefinitions({
    subscriptionId: plan.subscriptionId,
    runAz,
  });
  const resolutions = resolvePlannedRoleDefinitions({ plan, definitions });
  const roleAssignments = loadRoleAssignments({
    subscriptionId: plan.subscriptionId,
    runAz,
  });
  const identities = resolveMatrixIdentities({ matrix, runAz });
  const expectedByRole = buildExpectedAssignmentsByRole({
    plan,
    matrix,
    identities,
    subscriptionId: plan.subscriptionId,
  });
  const { assignmentInventory } = validateExistingAssignments({
    config,
    plan,
    matrix,
    identities,
    resolutions,
    definitions,
    roleAssignments,
    subscriptionId: plan.subscriptionId,
  });
  const provisioningEntry = matrix.find(
    (entry) =>
      entry.app === 'infrastructure' && entry.operation === 'provisioning',
  );
  assert(provisioningEntry, 'Missing provisioning identity matrix entry.');
  const provisioningIdentity = identities.find(
    (identity) => identity.environment === provisioningEntry.environment,
  );
  assert(
    provisioningIdentity,
    'Missing resolved provisioning identity for planned assignments.',
  );
  const assignmentChanges = buildAssignmentChanges({
    plan,
    resolutions,
    roleAssignments,
    principalId: provisioningIdentity.principalId,
  });
  const affectedAssignments = collectAffectedAssignments({
    resolutions,
    roleAssignments,
    expectedByRole,
  });
  const roleChanges = resolutions.map((resolution) => ({
    type: 'role-definition',
    operation: resolution.operation,
    roleName: resolution.role.roleName,
    roleDefinitionGuid: resolution.guid,
    roleDefinitionId: roleDefinitionPath(plan.subscriptionId, resolution.guid),
    scope: resolution.role.scope,
    description: resolution.role.description,
    actions: [...resolution.role.actions],
    proposedPermissions: resolution.proposedPermissions,
    currentPermissions: resolution.currentPermissions,
    ...(resolution.permissionDiff
      ? { permissionDiff: resolution.permissionDiff }
      : {}),
    ownership: resolution.ownership,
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
    identities,
    assignmentInventory,
    assignmentInventoryComplete: true,
    inheritedAssignmentsConsidered: true,
    roleChanges,
    assignmentChanges,
    affectedAssignments,
    changes: [...roleChanges, ...assignmentChanges],
    valid: true,
    conflicts: [],
  };
  reconciliation.planFingerprint = computeRbacPlanFingerprint(reconciliation);
  validateRbacReconciliation(reconciliation);
  return reconciliation;
}

function roleDefinitionBody(role) {
  return {
    properties: {
      roleName: role.roleName,
      description: role.description,
      type: CUSTOM_ROLE_TYPE,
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

function applyRoleChange({ change, runAz }) {
  if (change.operation === 'no-op') {
    return {
      type: 'role-definition-unchanged',
      roleName: change.roleName,
      roleDefinitionId: change.roleDefinitionId,
      scope: change.scope,
      actions: change.actions,
    };
  }
  const url = `https://management.azure.com${change.roleDefinitionId}?api-version=2022-04-01`;
  runAz([
    'rest',
    '--method',
    'PUT',
    '--url',
    url,
    '--body',
    JSON.stringify(roleDefinitionBody(change)),
    '--only-show-errors',
  ]);
  return {
    type: 'role-definition-upserted',
    operation: change.operation,
    roleName: change.roleName,
    roleDefinitionId: change.roleDefinitionId,
    scope: change.scope,
    actions: change.actions,
  };
}

function applyAssignmentChange({ change, subscriptionId, runAz }) {
  if (change.operation === 'present') {
    return {
      type: 'role-assignment-present',
      roleName: change.roleName,
      scope: change.scope,
      assigneeDisplayName: change.assigneeDisplayName,
      principalId: change.principalId,
      roleDefinitionId: change.roleDefinitionId,
    };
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
    subscriptionId,
    '--only-show-errors',
  ]);
  return {
    type: 'role-assignment-created',
    roleName: change.roleName,
    scope: change.scope,
    assigneeDisplayName: change.assigneeDisplayName,
    principalId: change.principalId,
    roleDefinitionId: change.roleDefinitionId,
  };
}

function summarizeChange(change) {
  return {
    type: change.type,
    operation: change.operation,
    roleName: change.roleName,
    roleDefinitionId: change.roleDefinitionId,
    scope: change.scope,
  };
}

export function applyRbacRemediation({
  plan,
  reviewedFingerprint,
  runAz = defaultRunAz,
  workspaceRoot = process.cwd(),
}) {
  validateRbacPlan(plan);
  assert(
    typeof reviewedFingerprint === 'string' &&
      FINGERPRINT_PATTERN.test(reviewedFingerprint),
    'A reviewed --live plan fingerprint (64 lowercase hex characters) is required for --apply.',
  );
  const live = createLiveRbacReconciliation({ plan, runAz, workspaceRoot });
  validateRbacReconciliation(live);
  assert(
    live.planFingerprint === reviewedFingerprint,
    `Live RBAC state drifted from reviewed plan fingerprint '${reviewedFingerprint}' (current '${live.planFingerprint}'); refusing to apply. Re-run --live and review the new plan before applying.`,
  );
  const steps = [
    ...live.roleChanges.map((change) => ({
      change,
      apply: () => applyRoleChange({ change, runAz }),
    })),
    ...live.assignmentChanges.map((change) => ({
      change,
      apply: () =>
        applyAssignmentChange({
          change,
          subscriptionId: live.plan.subscriptionId,
          runAz,
        }),
    })),
  ];
  const applied = [];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    try {
      applied.push(step.apply());
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const failure = new Error(
        `RBAC remediation failed while applying '${step.change.type}:${step.change.roleName}' after ${applied.length} completed step(s): ${detail}. Re-run --live to inspect remaining changes, then apply with the new reviewed plan fingerprint.`,
      );
      failure.partialResult = {
        status: 'partial-failure',
        mode: 'apply',
        subscriptionId: live.plan.subscriptionId,
        tenantId: live.plan.tenantId,
        account: live.account,
        reviewedPlanFingerprint: reviewedFingerprint,
        applied: [...applied],
        failedChange: summarizeChange(step.change),
        remainingChanges: steps
          .slice(index + 1)
          .map((entry) => summarizeChange(entry.change)),
      };
      throw failure;
    }
  }
  return {
    status: 'applied',
    mode: 'apply',
    subscriptionId: live.plan.subscriptionId,
    tenantId: live.plan.tenantId,
    account: live.account,
    reviewedPlanFingerprint: reviewedFingerprint,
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
    try {
      const result = applyRbacRemediation({
        plan,
        reviewedFingerprint: options.planFingerprint,
        workspaceRoot: options.workspaceRoot,
      });
      process.stdout.write(
        `${JSON.stringify({ ...result, authorizeProviderPermissions: options.authorizeProviderPermissions }, null, 2)}\n`,
      );
      return;
    } catch (error) {
      if (error?.partialResult) {
        process.stdout.write(
          `${JSON.stringify({ ...error.partialResult, error: error.message }, null, 2)}\n`,
        );
      }
      throw error;
    }
  }
  if (options.live) {
    const reconciliation = createLiveRbacReconciliation({
      plan,
      workspaceRoot: options.workspaceRoot,
    });
    process.stdout.write(`${JSON.stringify(reconciliation, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    `${JSON.stringify({ status: 'planned', mode: 'dry-run', plan }, null, 2)}\n`,
  );
}

runCliMain(import.meta.url, runCli);
