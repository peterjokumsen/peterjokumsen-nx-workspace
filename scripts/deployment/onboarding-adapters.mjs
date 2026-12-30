import { spawnSync } from 'node:child_process';

const NOT_FOUND_PATTERN =
  /\b(?:ResourceNotFound|ResourceGroupNotFound|StaticWebAppNotFound|NotFound|Request_ResourceNotFound)\b/i;

function defaultRunCommand(command, args, { input } = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    input,
  });
  if (result.error) {
    throw new Error(`Unable to execute '${command}': ${result.error.message}`);
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function truncate(text) {
  return String(text ?? '')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-2)
    .join(' ')
    .slice(0, 400);
}

function commandError(label, result) {
  const detail = truncate(result.stderr || result.stdout);
  const suffix = detail ? `: ${detail}` : '.';
  return new Error(`${label} failed${suffix}`);
}

function runJson(runCommand, command, args, options = {}) {
  const result = runCommand(command, args, options);
  if (result.status !== 0) {
    throw commandError(`Command '${command} ${args[0] ?? ''}'`, result);
  }
  const output = result.stdout.trim();
  if (!output) {
    return null;
  }
  try {
    return JSON.parse(output);
  } catch {
    throw new Error(
      `Command '${command} ${args[0] ?? ''}' returned invalid JSON.`,
    );
  }
}

function parsePages(payload, key) {
  if (Array.isArray(payload)) {
    return payload.flatMap((page) => {
      if (Array.isArray(page)) {
        return page;
      }
      return Array.isArray(page?.[key]) ? page[key] : [];
    });
  }
  return Array.isArray(payload?.[key]) ? payload[key] : [];
}

function normalizeAppRegistration(raw) {
  return {
    id: raw?.id ?? raw?.objectId ?? null,
    appId: raw?.appId ?? null,
    displayName: raw?.displayName ?? null,
  };
}

function normalizeServicePrincipal(raw) {
  return {
    id: raw?.id ?? raw?.objectId ?? null,
    appId: raw?.appId ?? null,
  };
}

function normalizeFederation(raw) {
  return {
    name: raw?.name ?? null,
    issuer: raw?.issuer ?? null,
    subject: raw?.subject ?? null,
    audiences: Array.isArray(raw?.audiences) ? raw.audiences : [],
  };
}

function normalizeRoleDefinition(raw) {
  let actions = [];
  if (Array.isArray(raw?.permissions?.[0]?.actions)) {
    actions = raw.permissions[0].actions;
  } else if (Array.isArray(raw?.actions)) {
    actions = raw.actions;
  }
  return {
    id: raw?.id ?? null,
    name: raw?.name ?? raw?.Name ?? null,
    displayName: raw?.roleName ?? raw?.displayName ?? raw?.Name ?? null,
    isCustom:
      raw?.type === 'CustomRole' ||
      raw?.isCustom === true ||
      raw?.IsCustom === true,
    actions,
    assignableScopes: Array.isArray(raw?.assignableScopes)
      ? raw.assignableScopes
      : [],
  };
}

function normalizeRoleAssignment(raw) {
  return {
    id: raw?.id ?? null,
    principalId: raw?.principalId ?? null,
    roleDefinitionId: raw?.roleDefinitionId ?? null,
    scope: raw?.scope ?? null,
  };
}

function normalizeEnvironment(raw) {
  return {
    name: raw?.name,
    protection_rules: Array.isArray(raw?.protection_rules)
      ? raw.protection_rules
      : [],
    deployment_branch_policy: raw?.deployment_branch_policy ?? null,
  };
}

function bicepParameterArgs(parameters) {
  return Object.entries(parameters).map(
    ([key, value]) => `${key}=${String(value)}`,
  );
}

function secretNamesFromPages(payload) {
  return parsePages(payload, 'secrets')
    .map((secret) => secret?.name)
    .filter((name) => typeof name === 'string' && name.length > 0);
}

export function createCliOnboardingAdapter({
  runCommand = defaultRunCommand,
} = {}) {
  const az = (args, options) => runCommand('az', args, options);
  const azJson = (args, options) => runJson(runCommand, 'az', args, options);
  const ghJson = (args, options) => runJson(runCommand, 'gh', args, options);
  const azLookup = (args, label) => {
    const result = az(args);
    if (result.status !== 0) {
      if (NOT_FOUND_PATTERN.test(`${result.stderr}\n${result.stdout}`)) {
        return null;
      }
      throw commandError(label, result);
    }
    return JSON.parse(result.stdout);
  };
  return {
    async getAzureCliVersion() {
      const payload = azJson(['version', '--output', 'json']);
      return (
        payload?.['azure-cli'] ?? payload?.azureCli ?? payload?.version ?? null
      );
    },
    async getAccount({ subscriptionId }) {
      const raw = azJson([
        'account',
        'show',
        '--subscription',
        subscriptionId,
        '--output',
        'json',
      ]);
      return {
        subscriptionId: raw?.id ?? raw?.subscriptionId ?? null,
        tenantId: raw?.tenantId ?? null,
        name: raw?.name ?? null,
      };
    },
    async showResourceGroup({ subscriptionId, name }) {
      const raw = azLookup(
        [
          'group',
          'show',
          '--name',
          name,
          '--subscription',
          subscriptionId,
          '--output',
          'json',
        ],
        'Azure resource group preflight',
      );
      if (!raw) {
        return null;
      }
      return {
        id: raw?.id ?? null,
        name: raw?.name ?? name,
        location: raw?.location ?? null,
      };
    },
    async showStaticWebApp({ subscriptionId, resourceGroup, name }) {
      const raw = azLookup(
        [
          'staticwebapp',
          'show',
          '--name',
          name,
          '--resource-group',
          resourceGroup,
          '--subscription',
          subscriptionId,
          '--output',
          'json',
        ],
        'Azure SWA preflight',
      );
      if (!raw) {
        return null;
      }
      return {
        id: raw?.id ?? null,
        name: raw?.name ?? name,
        resourceGroup,
        skuName: raw?.sku?.name ?? raw?.skuName ?? null,
        skuTier: raw?.sku?.tier ?? raw?.skuTier ?? null,
        stagingEnvironmentPolicy:
          raw?.stagingEnvironmentPolicy ??
          raw?.properties?.stagingEnvironmentPolicy ??
          null,
      };
    },
    async runBicepWhatIf({
      bicep,
      subscriptionId,
      validationLevel = 'ProviderNoRbac',
    }) {
      return azJson([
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
        subscriptionId,
        '--validation-level',
        validationLevel,
        '--no-pretty-print',
        '--parameters',
        ...bicepParameterArgs(bicep.parameters),
        '--output',
        'json',
      ]);
    },
    async deployBicep({ bicep, subscriptionId }) {
      // Subscription-scope deployments are incremental by ARM semantics and
      // `az deployment sub create` has no `--mode` option.
      return azJson([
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
        subscriptionId,
        '--parameters',
        ...bicepParameterArgs(bicep.parameters),
        '--output',
        'json',
      ]);
    },
    async listAppRegistrations({ displayName }) {
      const raw = azJson([
        'ad',
        'app',
        'list',
        '--display-name',
        displayName,
        '--query',
        '[].{id:id,appId:appId,displayName:displayName}',
        '--output',
        'json',
      ]);
      return (Array.isArray(raw) ? raw : [])
        .map(normalizeAppRegistration)
        .filter((entry) => entry.displayName === displayName);
    },
    async createAppRegistration({ displayName }) {
      const raw = azJson([
        'ad',
        'app',
        'create',
        '--display-name',
        displayName,
        '--sign-in-audience',
        'AzureADMyOrg',
        '--output',
        'json',
      ]);
      return normalizeAppRegistration(raw);
    },
    async listServicePrincipals({ appId }) {
      const raw = azJson([
        'ad',
        'sp',
        'list',
        '--filter',
        `appId eq '${appId}'`,
        '--query',
        '[].{id:id,appId:appId}',
        '--output',
        'json',
      ]);
      return (Array.isArray(raw) ? raw : [])
        .map(normalizeServicePrincipal)
        .filter((entry) => entry.appId === appId);
    },
    async createServicePrincipal({ appId }) {
      const raw = azJson([
        'ad',
        'sp',
        'create',
        '--id',
        appId,
        '--output',
        'json',
      ]);
      return normalizeServicePrincipal(raw);
    },
    async listFederatedCredentials({ appObjectId }) {
      const raw = azJson([
        'ad',
        'app',
        'federated-credential',
        'list',
        '--id',
        appObjectId,
        '--output',
        'json',
      ]);
      return (Array.isArray(raw) ? raw : []).map(normalizeFederation);
    },
    async createFederatedCredential({ appObjectId, credential }) {
      const raw = azJson([
        'ad',
        'app',
        'federated-credential',
        'create',
        '--id',
        appObjectId,
        '--parameters',
        JSON.stringify({
          name: credential.name,
          issuer: credential.issuer,
          subject: credential.subject,
          audiences: credential.audiences,
          description: `GitHub Actions environment ${credential.name}`,
        }),
        '--output',
        'json',
      ]);
      return normalizeFederation(raw);
    },
    async listRoleDefinitions({ roleDefinitionGuid }) {
      const raw = azJson([
        'role',
        'definition',
        'list',
        '--name',
        roleDefinitionGuid,
        '--output',
        'json',
      ]);
      return (Array.isArray(raw) ? raw : []).map(normalizeRoleDefinition);
    },
    async createRoleDefinition({ roleDefinition }) {
      const raw = azJson([
        'role',
        'definition',
        'create',
        '--role-definition',
        JSON.stringify({
          Name: roleDefinition.name,
          IsCustom: true,
          Description: roleDefinition.description,
          Actions: roleDefinition.actions,
          NotActions: [],
          AssignableScopes: roleDefinition.assignableScopes,
        }),
        '--output',
        'json',
      ]);
      return normalizeRoleDefinition(raw);
    },
    async listRoleAssignments({ principalId }) {
      const raw = azJson([
        'role',
        'assignment',
        'list',
        '--assignee',
        principalId,
        '--all',
        '--output',
        'json',
      ]);
      return (Array.isArray(raw) ? raw : []).map(normalizeRoleAssignment);
    },
    async createRoleAssignment({ principalId, roleDefinitionId, scope }) {
      const raw = azJson([
        'role',
        'assignment',
        'create',
        '--assignee-object-id',
        principalId,
        '--assignee-principal-type',
        'ServicePrincipal',
        '--role',
        roleDefinitionId,
        '--scope',
        scope,
        '--output',
        'json',
      ]);
      return normalizeRoleAssignment(raw);
    },
    async listEnvironments({ repository }) {
      const raw = ghJson([
        'api',
        '--paginate',
        '--slurp',
        `repos/${repository}/environments?per_page=100`,
      ]);
      return parsePages(raw, 'environments').map(normalizeEnvironment);
    },
    async listBranchPolicies({ repository, environment }) {
      const raw = ghJson([
        'api',
        '--paginate',
        '--slurp',
        `repos/${repository}/environments/${encodeURIComponent(environment)}/deployment-branch-policies?per_page=100`,
      ]);
      return parsePages(raw, 'branch_policies').map((policy) => ({
        name: policy?.name ?? null,
        type: policy?.type ?? null,
      }));
    },
    async resolveUserId({ login }) {
      const raw = ghJson(['api', `users/${encodeURIComponent(login)}`]);
      return raw?.id ?? null;
    },
    async createEnvironment({ repository, environment, configuration }) {
      const result = runCommand(
        'gh',
        [
          'api',
          '--method',
          'PUT',
          `repos/${repository}/environments/${encodeURIComponent(environment)}`,
          '--input',
          '-',
        ],
        { input: JSON.stringify(configuration) },
      );
      if (result.status !== 0) {
        throw commandError(
          `Creating GitHub Environment '${environment}'`,
          result,
        );
      }
    },
    async createBranchPolicy({ repository, environment, branch }) {
      const result = runCommand(
        'gh',
        [
          'api',
          '--method',
          'POST',
          `repos/${repository}/environments/${encodeURIComponent(environment)}/deployment-branch-policies`,
          '--input',
          '-',
        ],
        { input: JSON.stringify({ name: branch, type: 'branch' }) },
      );
      if (result.status !== 0) {
        throw commandError(
          `Creating branch policy for '${environment}'`,
          result,
        );
      }
    },
    async listRepositorySecrets({ repository }) {
      const raw = ghJson([
        'api',
        '--paginate',
        '--slurp',
        `repos/${repository}/actions/secrets?per_page=100`,
      ]);
      return secretNamesFromPages(raw);
    },
    async listEnvironmentSecrets({ repository, environment }) {
      const raw = ghJson([
        'api',
        '--paginate',
        '--slurp',
        `repos/${repository}/environments/${encodeURIComponent(environment)}/secrets?per_page=100`,
      ]);
      return secretNamesFromPages(raw);
    },
    async setEnvironmentSecret({ repository, environment, name, value }) {
      const result = runCommand(
        'gh',
        ['secret', 'set', name, '--repo', repository, '--env', environment],
        { input: `${value}\n` },
      );
      if (result.status !== 0) {
        throw commandError(`Setting environment secret '${name}'`, result);
      }
    },
  };
}
