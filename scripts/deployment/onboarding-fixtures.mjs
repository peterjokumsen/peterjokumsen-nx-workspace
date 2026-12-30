import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOnboardingArgs } from './onboarding-plan.mjs';

export const REPOSITORY_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const TEST_SUBSCRIPTION = 'sub-1';
export const TEST_TENANT = 'tenant-1';
export const TEST_REPOSITORY = 'peterjokumsen/peterjokumsen-nx-workspace';

export function syntheticApplication() {
  return {
    name: 'my-app',
    project: 'my-app',
    subDomain: 'my-app',
    enabled: true,
    credentials: 'shared',
    environments: {
      preview: 'my-app-preview',
      staging: 'my-app-staging',
      production: 'my-app-production',
      cleanup: 'my-app-cleanup',
    },
    build: {
      pull_request: 'production',
      push: 'production',
    },
    artifact: {
      staticPath: 'dist/apps/my-app/browser',
      policy: 'default',
    },
    preview: {
      enabled: true,
      environment: 'pull-request',
    },
    production: {
      enabled: true,
      environment: 'production',
      resourceName: 'my-app-static-web-app',
      resourceGroup: 'my-app-swa-rg',
      provision: {
        enabled: true,
        parameters: {
          dailyQuotaGb: '0.05',
          appInsightsSamplingPercentage: '50',
        },
      },
    },
    cleanup: {
      enabled: true,
    },
  };
}

export function writeSyntheticWorkspace(mutateConfig = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'onboarding-ws-'));
  cpSync(join(REPOSITORY_ROOT, '.biceps'), join(dir, '.biceps'), {
    recursive: true,
  });
  mkdirSync(join(dir, '.github', 'deployment'), { recursive: true });
  const config = JSON.parse(
    readFileSync(
      join(REPOSITORY_ROOT, '.github', 'deployment', 'apps.json'),
      'utf8',
    ),
  );
  config.applications.push(syntheticApplication());
  mutateConfig(config);
  writeFileSync(
    join(dir, '.github', 'deployment', 'apps.json'),
    `${JSON.stringify(config, null, 2)}\n`,
  );
  return dir;
}

export function onboardingOptions(workspaceRoot, extraArgs = []) {
  return parseOnboardingArgs(
    ['--app', 'my-app', '--workspace-root', workspaceRoot, ...extraArgs],
    { cwd: workspaceRoot },
  );
}

export function liveOnboardingOptions(workspaceRoot, extraArgs = []) {
  return onboardingOptions(workspaceRoot, [
    '--subscription',
    TEST_SUBSCRIPTION,
    '--repository',
    TEST_REPOSITORY,
    ...extraArgs,
  ]);
}

export function createFakeOnboardingAdapter({
  account = {
    subscriptionId: TEST_SUBSCRIPTION,
    tenantId: TEST_TENANT,
    name: 'Test Subscription',
  },
  resourceGroup = null,
  staticWebApp = null,
  environments = [],
  branchPolicies = {},
  repositorySecrets = [],
  environmentSecrets = {},
  appRegistrations = [],
  servicePrincipals = [],
  federatedCredentials = {},
  roleDefinitions = {},
  roleAssignments = {},
  users = {},
} = {}) {
  const state = {
    account: { ...account },
    resourceGroup: resourceGroup ? structuredClone(resourceGroup) : null,
    staticWebApp: staticWebApp ? structuredClone(staticWebApp) : null,
    environments: structuredClone(environments),
    branchPolicies: structuredClone(branchPolicies),
    repositorySecrets: [...repositorySecrets],
    environmentSecrets: Object.fromEntries(
      Object.entries(environmentSecrets).map(([name, values]) => [
        name,
        [...values],
      ]),
    ),
    appRegistrations: structuredClone(appRegistrations),
    servicePrincipals: structuredClone(servicePrincipals),
    federatedCredentials: structuredClone(federatedCredentials),
    roleDefinitions: structuredClone(roleDefinitions),
    roleAssignments: structuredClone(roleAssignments),
    users: structuredClone(users),
    secretValues: {},
  };
  const calls = [];
  const failures = new Map();
  let counter = 0;

  const nextId = (prefix) => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
  const maybeFail = (method) => {
    const remaining = failures.get(method) ?? 0;
    if (remaining > 0) {
      failures.set(method, remaining - 1);
      throw new Error(`Injected ${method} failure.`);
    }
  };
  const record = (method, details = {}) => {
    calls.push({ method, ...details });
  };

  const adapter = {
    async getAccount() {
      record('getAccount');
      return { ...state.account };
    },
    async showResourceGroup() {
      record('showResourceGroup');
      return state.resourceGroup ? structuredClone(state.resourceGroup) : null;
    },
    async showStaticWebApp() {
      record('showStaticWebApp');
      return state.staticWebApp ? structuredClone(state.staticWebApp) : null;
    },
    async runBicepWhatIf({ bicep }) {
      record('runBicepWhatIf', {
        deploymentName: bicep.deploymentName,
        parameters: bicep.parameters,
      });
      return { changes: [] };
    },
    async deployBicep({ bicep }) {
      record('deployBicep', { deploymentName: bicep.deploymentName });
      maybeFail('deployBicep');
      const subscription = state.account.subscriptionId;
      state.resourceGroup = {
        id: `/subscriptions/${subscription}/resourceGroups/${bicep.resourceGroup}`,
        name: bicep.resourceGroup,
        location: bicep.parameters.location,
      };
      state.staticWebApp = {
        id: `/subscriptions/${subscription}/resourceGroups/${bicep.resourceGroup}/providers/Microsoft.Web/staticSites/${bicep.swaName}`,
        name: bicep.swaName,
        resourceGroup: bicep.resourceGroup,
        skuName: 'Free',
        skuTier: 'Free',
        stagingEnvironmentPolicy:
          bicep.parameters.stagingEnvironmentPolicy ?? 'Enabled',
      };
    },
    async listAppRegistrations({ displayName }) {
      record('listAppRegistrations', { displayName });
      return state.appRegistrations
        .filter((entry) => entry.displayName === displayName)
        .map((entry) => ({ ...entry }));
    },
    async createAppRegistration({ displayName }) {
      record('createAppRegistration', { displayName });
      maybeFail('createAppRegistration');
      const created = {
        id: nextId('app-object'),
        appId: nextId('client'),
        displayName,
      };
      state.appRegistrations.push(created);
      return { ...created };
    },
    async listServicePrincipals({ appId }) {
      record('listServicePrincipals', { appId });
      return state.servicePrincipals
        .filter((entry) => entry.appId === appId)
        .map((entry) => ({ ...entry }));
    },
    async createServicePrincipal({ appId }) {
      record('createServicePrincipal', { appId });
      maybeFail('createServicePrincipal');
      const created = { id: nextId('principal'), appId };
      state.servicePrincipals.push(created);
      return { ...created };
    },
    async listFederatedCredentials({ appObjectId }) {
      record('listFederatedCredentials', { appObjectId });
      return structuredClone(state.federatedCredentials[appObjectId] ?? []);
    },
    async createFederatedCredential({ appObjectId, credential }) {
      record('createFederatedCredential', {
        appObjectId,
        name: credential.name,
      });
      maybeFail('createFederatedCredential');
      const created = {
        name: credential.name,
        issuer: credential.issuer,
        subject: credential.subject,
        audiences: [...credential.audiences],
      };
      state.federatedCredentials[appObjectId] = [
        ...(state.federatedCredentials[appObjectId] ?? []),
        created,
      ];
      return { ...created };
    },
    async listRoleDefinitions({ roleDefinitionGuid }) {
      record('listRoleDefinitions', { roleDefinitionGuid });
      const definition = state.roleDefinitions[roleDefinitionGuid];
      return definition ? [structuredClone(definition)] : [];
    },
    async createRoleDefinition({ roleDefinition }) {
      record('createRoleDefinition', { name: roleDefinition.displayName });
      maybeFail('createRoleDefinition');
      const created = {
        id: `/subscriptions/${state.account.subscriptionId}/providers/Microsoft.Authorization/roleDefinitions/${roleDefinition.name}`,
        name: roleDefinition.name,
        displayName: roleDefinition.displayName,
        isCustom: true,
        actions: [...roleDefinition.actions],
        assignableScopes: [...roleDefinition.assignableScopes],
      };
      state.roleDefinitions[roleDefinition.name] = created;
      return structuredClone(created);
    },
    async listRoleAssignments({ principalId }) {
      record('listRoleAssignments', { principalId });
      return structuredClone(state.roleAssignments[principalId] ?? []);
    },
    async createRoleAssignment({ principalId, roleDefinitionId, scope }) {
      record('createRoleAssignment', { principalId, roleDefinitionId, scope });
      maybeFail('createRoleAssignment');
      const created = {
        id: nextId('assignment'),
        principalId,
        roleDefinitionId,
        scope,
      };
      state.roleAssignments[principalId] = [
        ...(state.roleAssignments[principalId] ?? []),
        created,
      ];
      return { ...created };
    },
    async listEnvironments() {
      record('listEnvironments');
      return structuredClone(state.environments);
    },
    async listBranchPolicies({ environment }) {
      record('listBranchPolicies', { environment });
      return structuredClone(state.branchPolicies[environment] ?? []);
    },
    async resolveUserId({ login }) {
      record('resolveUserId', { login });
      const id = state.users[login];
      return id === undefined ? null : id;
    },
    async createEnvironment({ environment, configuration }) {
      record('createEnvironment', { environment });
      maybeFail('createEnvironment');
      if (!state.environments.some((entry) => entry.name === environment)) {
        const reviewers = Array.isArray(configuration?.reviewers)
          ? configuration.reviewers
          : [];
        state.environments.push({
          name: environment,
          protection_rules:
            reviewers.length > 0
              ? [{ type: 'required_reviewers', reviewers }]
              : [],
          deployment_branch_policy:
            configuration?.deployment_branch_policy ?? null,
        });
      }
    },
    async createBranchPolicy({ environment, branch }) {
      record('createBranchPolicy', { environment, branch });
      maybeFail('createBranchPolicy');
      state.branchPolicies[environment] = [
        ...(state.branchPolicies[environment] ?? []),
        { name: branch, type: 'branch' },
      ];
    },
    async listRepositorySecrets() {
      record('listRepositorySecrets');
      return [...state.repositorySecrets];
    },
    async listEnvironmentSecrets({ environment }) {
      record('listEnvironmentSecrets', { environment });
      return [...(state.environmentSecrets[environment] ?? [])];
    },
    async setEnvironmentSecret({ environment, name, value }) {
      record('setEnvironmentSecret', { environment, name });
      maybeFail('setEnvironmentSecret');
      const names = new Set(state.environmentSecrets[environment] ?? []);
      names.add(name);
      state.environmentSecrets[environment] = [...names];
      if (!state.secretValues[environment]) {
        state.secretValues[environment] = {};
      }
      state.secretValues[environment][name] = value;
    },
  };

  return {
    adapter,
    state,
    calls,
    failNext(method, times = 1) {
      failures.set(method, (failures.get(method) ?? 0) + times);
    },
  };
}
