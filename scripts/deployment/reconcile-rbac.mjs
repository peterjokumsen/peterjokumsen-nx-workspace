#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { runCliMain } from '../ci/cli-args.mjs';
import { getSwaResource, loadDeploymentConfig } from './config.mjs';
import { validateIdentityMatrix } from './identities.mjs';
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

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function uniqueSorted(actions) {
  return [...new Set(actions)].sort((left, right) => left.localeCompare(right));
}

const RBAC_BOOLEAN_OPTIONS = Object.freeze({
  apply: 'apply',
  'authorize-provider-permissions': 'authorizeProviderPermissions',
  help: 'help',
});
const RBAC_VALUE_OPTIONS = Object.freeze({
  subscription: 'subscription',
  'workspace-root': 'workspaceRoot',
});

export function parseRbacReconcileArgs(argv) {
  const options = {
    subscription: null,
    workspaceRoot: process.cwd(),
    apply: false,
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

export function rbacReconcileUsage() {
  return [
    'Usage: node scripts/deployment/reconcile-rbac.mjs --subscription <id> [options]',
    '',
    'Default is a credential-free plan (no Azure calls or mutations).',
    '',
    'Options:',
    '  --subscription <id>                  Explicit Azure subscription id',
    '  --workspace-root <path>              Workspace root (default: cwd)',
    '  --authorize-provider-permissions     Include target-RG provider roles for provisioning',
    '  --apply                              Apply the idempotent remediation through Azure CLI',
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
  workspaceRoot = process.cwd(),
  authorizeProviderPermissions = false,
}) {
  assert(
    typeof subscriptionId === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(subscriptionId),
    'An explicit --subscription id is required.',
  );
  const config = loadDeploymentConfig(workspaceRoot);
  const matrix = validateIdentityMatrix(config);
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
  return {
    schemaVersion: RECONCILE_RBAC_SCHEMA_VERSION,
    subscriptionId,
    authorizeProviderPermissions,
    roleDefinitions,
    roleAssignments,
  };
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

export function applyRbacRemediation({ plan, runAz = defaultRunAz }) {
  const applied = [];
  for (const role of plan.roleDefinitions) {
    const existing = runAz([
      'role',
      'definition',
      'list',
      '--name',
      role.roleName,
      '--subscription',
      plan.subscriptionId,
      '--query',
      '[0].name',
      '-o',
      'tsv',
    ]);
    const guid = existing || role.deterministicGuid;
    const roleDefinitionId = `/subscriptions/${plan.subscriptionId}/providers/Microsoft.Authorization/roleDefinitions/${guid}`;
    const url = `https://management.azure.com${roleDefinitionId}?api-version=2022-04-01`;
    const description =
      role.kind === 'application-resource-group' ||
      role.kind === 'dns-resource-group'
        ? `Scoped provisioning provider writes for ${role.scope}`
        : 'Reconciled least-privilege deployment role from canonical identity matrix';
    runAz([
      'rest',
      '--method',
      'PUT',
      '--url',
      url,
      '--body',
      JSON.stringify(
        roleDefinitionBody({
          ...role,
          description,
        }),
      ),
      '--only-show-errors',
    ]);
    applied.push({
      type: 'role-definition-upserted',
      roleName: role.roleName,
      roleDefinitionId,
      scope: role.scope,
      actions: role.actions,
    });
  }
  if (plan.roleAssignments.length > 0) {
    const appId = runAz([
      'ad',
      'app',
      'list',
      '--display-name',
      PROVISIONING_APP_DISPLAY_NAME,
      '--query',
      '[0].appId',
      '-o',
      'tsv',
    ]);
    assert(
      appId.length > 0,
      `Provisioning app registration '${PROVISIONING_APP_DISPLAY_NAME}' not found.`,
    );
    const principalId = runAz([
      'ad',
      'sp',
      'list',
      '--filter',
      `appId eq '${appId}'`,
      '--query',
      '[0].id',
      '-o',
      'tsv',
    ]);
    assert(
      principalId.length > 0,
      `Service principal for '${PROVISIONING_APP_DISPLAY_NAME}' not found.`,
    );
    for (const assignment of plan.roleAssignments) {
      const existing = runAz([
        'role',
        'assignment',
        'list',
        '--assignee',
        principalId,
        '--role',
        assignment.roleName,
        '--scope',
        assignment.scope,
        '--subscription',
        plan.subscriptionId,
        '--query',
        '[0].id',
        '-o',
        'tsv',
      ]);
      if (existing) {
        applied.push({
          type: 'role-assignment-present',
          ...assignment,
        });
        continue;
      }
      runAz([
        'role',
        'assignment',
        'create',
        '--assignee-object-id',
        principalId,
        '--assignee-principal-type',
        'ServicePrincipal',
        '--role',
        assignment.roleName,
        '--scope',
        assignment.scope,
        '--subscription',
        plan.subscriptionId,
        '--only-show-errors',
      ]);
      applied.push({
        type: 'role-assignment-created',
        ...assignment,
      });
    }
  }
  return {
    status: 'applied',
    subscriptionId: plan.subscriptionId,
    applied,
  };
}

async function runCli(argv) {
  const options = parseRbacReconcileArgs(argv);
  if (options.help) {
    process.stdout.write(`${rbacReconcileUsage()}\n`);
    return;
  }
  assert(options.subscription, '--subscription <id> is required (see --help).');
  const plan = createRbacRemediationPlan({
    subscriptionId: options.subscription,
    workspaceRoot: options.workspaceRoot,
    authorizeProviderPermissions: options.authorizeProviderPermissions,
  });
  if (!options.apply) {
    process.stdout.write(
      `${JSON.stringify({ status: 'planned', mode: 'dry-run', plan }, null, 2)}\n`,
    );
    return;
  }
  const result = applyRbacRemediation({ plan });
  process.stdout.write(
    `${JSON.stringify({ ...result, authorizeProviderPermissions: options.authorizeProviderPermissions }, null, 2)}\n`,
  );
}

runCliMain(import.meta.url, runCli);
