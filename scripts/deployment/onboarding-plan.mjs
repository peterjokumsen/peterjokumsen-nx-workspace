import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  EXPECTED_REPOSITORY,
  buildBicepParameters,
  getApplication,
  getEnvironmentName,
  getSwaResource,
  loadDeploymentConfig,
} from './config.mjs';
import {
  AZURE_IDENTITY_AUDIENCE,
  AZURE_IDENTITY_ISSUER,
  INFRASTRUCTURE_MINIMUM_AZURE_CLI_VERSION,
  INFRASTRUCTURE_WHAT_IF_VALIDATION_LEVEL,
  validateIdentityMatrix,
} from './identities.mjs';

export const ONBOARDING_SCHEMA_VERSION = 1;
export const ONBOARDING_REPOSITORY = EXPECTED_REPOSITORY;
export const ONBOARDING_SHARED_TOKEN_ACK_FLAG =
  '--acknowledge-shared-token-risk';
export const FAMILY_QUEST_APP = 'family-quest';
export const INFRASTRUCTURE_DNS_RESOURCE_GROUP = 'peterjokumsen-dns-rg';

const VALUE_FLAGS = new Set([
  'app',
  'subscription',
  'repository',
  'tenant',
  'workspace-root',
  'provisioning-reviewer',
]);
const BOOLEAN_FLAGS = new Set([
  'apply',
  'preflight',
  'what-if',
  'acknowledge-shared-token-risk',
  'authorize-provider-permissions',
  'infrastructure',
  'help',
]);
const BOOLEAN_OPTION_KEYS = Object.freeze({
  apply: 'apply',
  preflight: 'preflight',
  'what-if': 'whatIf',
  'acknowledge-shared-token-risk': 'acknowledgeSharedTokenRisk',
  'authorize-provider-permissions': 'authorizeProviderPermissions',
  infrastructure: 'infrastructure',
  help: 'help',
});
const VALUE_OPTION_KEYS = Object.freeze({
  app: 'app',
  subscription: 'subscription',
  repository: 'repository',
  tenant: 'tenant',
  'workspace-root': 'workspaceRoot',
  'provisioning-reviewer': 'provisioningReviewer',
});

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function camelCaseFlag(flag) {
  return flag.replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase());
}

export function parseOnboardingArgs(argv, { cwd = process.cwd() } = {}) {
  const options = {};
  const seen = new Set();
  let optionsSeparatorIndex = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--' && optionsSeparatorIndex === null) {
      optionsSeparatorIndex = index;
      continue;
    }
    assert(
      typeof argument === 'string' && argument.startsWith('--'),
      `Unexpected onboarding argument: '${String(argument)}'. Use --help for usage.`,
    );
    const [rawFlag, inlineValue] = argument.slice(2).split('=', 2);
    assert(
      VALUE_FLAGS.has(rawFlag) || BOOLEAN_FLAGS.has(rawFlag),
      `Unknown onboarding option '--${rawFlag}'. Use --help for usage.`,
    );
    assert(!seen.has(rawFlag), `Duplicate onboarding option '--${rawFlag}'.`);
    seen.add(rawFlag);
    if (BOOLEAN_FLAGS.has(rawFlag)) {
      assert(
        inlineValue === undefined,
        `Option '--${rawFlag}' does not take a value.`,
      );
      options[BOOLEAN_OPTION_KEYS[rawFlag]] = true;
      continue;
    }
    let value = inlineValue;
    if (value === undefined) {
      value = argv[index + 1];
      assert(
        value !== undefined && !value.startsWith('--'),
        `Option '--${rawFlag}' requires a value.`,
      );
      index += 1;
    }
    assert(value.length > 0, `Option '--${rawFlag}' requires a value.`);
    options[VALUE_OPTION_KEYS[rawFlag]] = value;
  }
  return {
    app: options.app ?? null,
    subscription: options.subscription ?? null,
    repository: options.repository ?? null,
    tenant: options.tenant ?? null,
    workspaceRoot: options.workspaceRoot ?? cwd,
    provisioningReviewer: options.provisioningReviewer ?? null,
    apply: options.apply === true,
    preflight: options.preflight === true,
    whatIf: options.whatIf === true,
    acknowledgeSharedTokenRisk: options.acknowledgeSharedTokenRisk === true,
    authorizeProviderPermissions: options.authorizeProviderPermissions === true,
    infrastructure: options.infrastructure === true,
    help: options.help === true,
  };
}

export function onboardingUsage() {
  return [
    'Usage: pnpm run deployment:setup -- --app <registered-app> [options]',
    '       pnpm run deployment:setup -- --infrastructure [options]',
    '',
    'Default mode is a credential-free local dry-run plan. Live operations require',
    '--subscription and an explicit trusted --repository.',
    '',
    'Options:',
    '  --app <name>                         Registered application to onboard',
    '  --infrastructure                     Plan/bootstrap repository infrastructure identities/environments',
    '  --subscription <id-or-name>          Explicit Azure subscription target',
    '  --repository <owner/repo>            Explicit trusted repository context',
    '  --tenant <id>                        Optional tenant expectation for live checks',
    '  --workspace-root <path>              Workspace root (default: cwd)',
    '  --preflight                          Read-only Azure/GitHub preflight',
    '  --what-if                            Read-only Azure preflight plus Bicep what-if',
    '  --apply                              Execute approved onboarding/bootstrap mutations',
    '  --provisioning-reviewer <login>      Required reviewer login when creating protected azure-provisioning',
    '  --authorize-provider-permissions     Include separately reviewed target RG provider RBAC assignments',
    `  --acknowledge-shared-token-risk      Required for application --apply (${ONBOARDING_SHARED_TOKEN_ACK_FLAG})`,
    '  --help                               Show this help',
  ].join('\n');
}

export function resolveOnboardingMode(options) {
  assert(
    !(options.apply && options.whatIf),
    '--what-if is read-only and cannot be combined with --apply.',
  );
  if (options.apply) {
    return 'apply';
  }
  if (options.whatIf) {
    return 'what-if';
  }
  if (options.preflight) {
    return 'preflight';
  }
  return 'dry-run';
}

function validateTargetValue(value, label) {
  if (value === null || value === undefined) {
    return;
  }
  assert(
    typeof value === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value),
    `${label} must be an explicit non-empty identifier.`,
  );
}

export function validateOnboardingOptions(options) {
  if (options.help) {
    return { mode: 'help' };
  }
  if (options.infrastructure) {
    assert(
      options.app === null,
      '--infrastructure cannot be combined with --app.',
    );
    assert(
      options.provisioningReviewer === null ||
        /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(
          options.provisioningReviewer,
        ),
      '--provisioning-reviewer must be a GitHub username.',
    );
  } else {
    assert(
      typeof options.app === 'string' && /^[a-z0-9-]+$/.test(options.app),
      '--app <registered-app> is required.',
    );
    assert(
      options.provisioningReviewer === null,
      '--provisioning-reviewer is only valid with --infrastructure.',
    );
    assert(
      options.authorizeProviderPermissions !== true,
      '--authorize-provider-permissions is only valid with --infrastructure.',
    );
  }
  validateTargetValue(options.subscription, '--subscription');
  validateTargetValue(options.tenant, '--tenant');
  assert(
    typeof options.workspaceRoot === 'string' &&
      options.workspaceRoot.length > 0,
    '--workspace-root must be a path.',
  );
  if (options.repository !== null) {
    assert(
      options.repository === ONBOARDING_REPOSITORY,
      `--repository must be the trusted repository '${ONBOARDING_REPOSITORY}'.`,
    );
  }
  const mode = resolveOnboardingMode(options);
  if (mode !== 'dry-run') {
    assert(
      options.subscription !== null,
      `--subscription is required for --${mode === 'apply' ? 'apply' : mode}.`,
    );
    assert(
      options.repository === ONBOARDING_REPOSITORY,
      `Explicit --repository ${ONBOARDING_REPOSITORY} is required for live onboarding.`,
    );
  }
  return { mode };
}

export function deterministicGuid(seed) {
  const bytes = Buffer.from(
    createHash('sha256').update(String(seed)).digest().subarray(0, 16),
  );
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function scopeSubscription(subscriptionId) {
  return subscriptionId ?? '<subscription>';
}

function subscriptionScope(subscriptionId, resource) {
  const subscription = scopeSubscription(subscriptionId);
  const subscriptionScopePath = `/subscriptions/${subscription}`;
  const resourceGroupScope = resource
    ? `${subscriptionScopePath}/resourceGroups/${resource.resourceGroup}`
    : null;
  return {
    subscription,
    subscriptionScope: subscriptionScopePath,
    resourceGroupScope,
    swaScope:
      resource && resourceGroupScope
        ? `${resourceGroupScope}/providers/Microsoft.Web/staticSites/${resource.swaName}`
        : null,
  };
}

function roleNameFor(entry) {
  return entry.app === 'infrastructure'
    ? `${entry.operation}-infrastructure-deployer`
    : `${entry.app}-${entry.operation}-swa-deployer`;
}

function buildRbac(entry, scopes) {
  const infrastructure = entry.app === 'infrastructure';
  const roleDefinitionGuid = deterministicGuid(
    infrastructure
      ? `infrastructure-role:${entry.operation}`
      : `static-web-app-role:${entry.app}:${entry.operation}`,
  );
  return {
    environment: entry.environment,
    app: entry.app,
    operation: entry.operation,
    identityName: entry.identityName,
    roleName: roleNameFor(entry),
    roleDefinitionGuid,
    roleDefinitionId: `/subscriptions/${scopes.subscription}/providers/Microsoft.Authorization/roleDefinitions/${roleDefinitionGuid}`,
    assignableScope: infrastructure
      ? scopes.subscriptionScope
      : scopes.resourceGroupScope,
    assignmentScope: infrastructure
      ? scopes.subscriptionScope
      : scopes.swaScope,
    actions: [...entry.permissions.rbacActions],
  };
}

function desiredEnvironment(entry, options = {}) {
  const reviewerLogin =
    entry.app === 'infrastructure' && entry.operation === 'provisioning'
      ? (options.provisioningReviewer ?? null)
      : null;
  return {
    name: entry.environment,
    app: entry.app,
    operation: entry.operation,
    protection: entry.protection,
    automatic: entry.protection !== 'protected',
    waitTimerMinutes: 0,
    reviewers: reviewerLogin ? [reviewerLogin] : [],
    reviewerLogin,
    deploymentBranchPolicy: {
      customBranchPolicies: true,
      allow: ['main'],
    },
  };
}

function validateOnboardingApplication(app, checks) {
  assert(
    app.enabled === true,
    `Application '${app.name}' is disabled and cannot be onboarded.`,
  );
  assert(
    app.name !== FAMILY_QUEST_APP,
    "Family Quest remains fail-closed and isolated; onboarding cannot provision or activate 'family-quest'.",
  );
  assert(
    !Object.hasOwn(app.production, 'authorizationVariable'),
    `Application '${app.name}' is activation-gated by '${String(app.production.authorizationVariable)}'; onboarding does not activate gated deployments.`,
  );
  assert(
    app.production.enabled === true &&
      app.production.provision.enabled === true,
    `Application '${app.name}' must have enabled production provisioning in the deployment registry.`,
  );
  assert(
    !(app.cleanup.enabled && !app.preview.enabled),
    `Application '${app.name}' cannot enable cleanup while previews are disabled.`,
  );
  assert(
    !(app.preview.enabled && app.credentials !== 'shared'),
    `Application '${app.name}' previews require the shared credential profile.`,
  );
  assert(
    !(
      app.preview.enabled &&
      app.production.stagingEnvironmentPolicy === 'Disabled'
    ),
    `Application '${app.name}' enables native previews but disables the SWA staging environment policy.`,
  );
  checks.push('application enabled and eligible for onboarding');
}

function clonePermissions(permissions) {
  return {
    ...permissions,
    rbacActions: [...permissions.rbacActions],
    ...(permissions.providerPermissionSets
      ? {
          providerPermissionSets: permissions.providerPermissionSets.map(
            (set) => ({ ...set, actions: [...set.actions] }),
          ),
        }
      : {}),
  };
}

function buildIdentityPlan({ app, matrixEntries, options }) {
  const resource = getSwaResource(app, 'production');
  const scopes = subscriptionScope(options.subscription, resource);
  return matrixEntries.map((entry) => {
    const rbac = buildRbac(entry, scopes);
    return {
      environment: entry.environment,
      app: entry.app,
      operation: entry.operation,
      identityName: entry.identityName,
      credentialProfile: entry.credentialProfile,
      secretNames: { ...entry.secretNames },
      oidc: {
        subject: entry.oidcSubject,
        issuer: entry.issuer ?? AZURE_IDENTITY_ISSUER,
        audience: entry.audience ?? AZURE_IDENTITY_AUDIENCE,
      },
      federationCredentialName: `github-${entry.environment}`,
      protection: entry.protection,
      resource: { ...entry.resource },
      permissions: clonePermissions(entry.permissions),
      rbac,
    };
  });
}

function providerPermissionScopes(config, provisioningEntry, scopes) {
  if (!provisioningEntry) {
    return [];
  }
  const sets = provisioningEntry.permissions.providerPermissionSets ?? [];
  const appSet = sets.find((set) => set.kind === 'application-resource-group');
  const dnsSet = sets.find((set) => set.kind === 'dns-resource-group');
  assert(
    appSet && dnsSet,
    'Provisioning provider permission sets are missing.',
  );
  const eligibleApps = config.applications.filter(
    (app) =>
      app.enabled &&
      app.production.enabled &&
      app.production.provision.enabled &&
      !app.production.authorizationVariable &&
      app.name !== FAMILY_QUEST_APP,
  );
  return [
    ...eligibleApps.map((app) => ({
      kind: 'application-resource-group',
      app: app.name,
      scope: `${scopes.subscriptionScope}/resourceGroups/${app.production.resourceGroup}`,
      roleName: `azure-provisioning-provider-${app.name}`,
      actions: [...appSet.actions],
    })),
    {
      kind: 'dns-resource-group',
      scope: `${scopes.subscriptionScope}/resourceGroups/${INFRASTRUCTURE_DNS_RESOURCE_GROUP}`,
      roleName: 'azure-provisioning-provider-dns',
      actions: [...dnsSet.actions],
    },
  ];
}

function buildProviderRbacBindings(scope) {
  const roleDefinitionGuid = deterministicGuid(
    `infrastructure-provider-role:${scope.kind}:${scope.scope}`,
  );
  return {
    environment: 'azure-provisioning',
    app: 'infrastructure',
    operation: `provider:${scope.kind}:${scope.app ?? 'dns'}`,
    identityName: 'azure-provisioning-deployer',
    roleName: scope.roleName,
    roleDefinitionGuid,
    roleDefinitionId: `/subscriptions/${scope.scope.split('/')[2]}/providers/Microsoft.Authorization/roleDefinitions/${roleDefinitionGuid}`,
    assignableScope: scope.scope,
    assignmentScope: scope.scope,
    actions: [...scope.actions],
  };
}

function buildInfrastructureIdentityPlan({ config, matrixEntries, options }) {
  const scopes = subscriptionScope(options.subscription);
  const provisioningEntry = matrixEntries.find(
    (entry) => entry.operation === 'provisioning',
  );
  const providerScopes = providerPermissionScopes(
    config,
    provisioningEntry,
    scopes,
  );
  return matrixEntries.map((entry) => {
    const rbac = buildRbac(entry, scopes);
    const identity = {
      environment: entry.environment,
      app: entry.app,
      operation: entry.operation,
      identityName: entry.identityName,
      credentialProfile: entry.credentialProfile,
      secretNames: { ...entry.secretNames },
      oidc: {
        subject: entry.oidcSubject,
        issuer: entry.issuer ?? AZURE_IDENTITY_ISSUER,
        audience: entry.audience ?? AZURE_IDENTITY_AUDIENCE,
      },
      federationCredentialName: `github-${entry.environment}`,
      protection: entry.protection,
      resource: { ...entry.resource },
      permissions: clonePermissions(entry.permissions),
      rbac,
    };
    if (entry.operation === 'provisioning') {
      identity.providerPermissions = {
        requiresSeparateAuthorization: true,
        authorized: options.authorizeProviderPermissions === true,
        scopes: providerScopes,
      };
      if (options.authorizeProviderPermissions === true) {
        identity.additionalRbac = providerScopes.map(buildProviderRbacBindings);
      }
    }
    return identity;
  });
}

function validateResourceTarget(config, app, workspaceRoot) {
  assert(
    config.infrastructure.template === '.biceps/main.bicep',
    `Onboarding must reuse the existing .biceps/main.bicep template, found '${config.infrastructure.template}'.`,
  );
  assert(
    existsSync(join(workspaceRoot, config.infrastructure.template)),
    `Bicep template '${config.infrastructure.template}' is missing from the workspace.`,
  );
  const resource = getSwaResource(app, 'production');
  assert(
    resource.resourceGroup === `${app.name}-swa-rg` &&
      resource.swaName === `${app.name}-static-web-app`,
    `Application '${app.name}' must map to its existing-design SWA resource.`,
  );
  return resource;
}

function buildInfrastructureBootstrapPlan({ options, workspaceRoot }) {
  const { mode } = validateOnboardingOptions(options);
  const checks = [];
  const config = loadDeploymentConfig(workspaceRoot);
  assert(
    existsSync(join(workspaceRoot, config.infrastructure.template)),
    `Bicep template '${config.infrastructure.template}' is missing from the workspace.`,
  );
  const matrix = validateIdentityMatrix(config);
  const operationOrder = (entry) => (entry.operation === 'what-if' ? 0 : 1);
  const matrixEntries = matrix
    .filter((entry) => entry.app === 'infrastructure')
    .sort((left, right) => operationOrder(left) - operationOrder(right));
  assert(
    matrixEntries.length === 2,
    'Infrastructure identity matrix must provide what-if and provisioning identities.',
  );
  const environments = matrixEntries.map((entry) =>
    desiredEnvironment(entry, options),
  );
  const identities = buildInfrastructureIdentityPlan({
    config,
    matrixEntries,
    options,
  });
  const provisioningIdentity = identities.find(
    (identity) => identity.operation === 'provisioning',
  );
  checks.push(
    'repository infrastructure identities reused from canonical matrix',
    'no application SWA or preview resources created by bootstrap',
    'no production, staging or Family Quest activation',
    'provider permissions require separate target resource-group authorization',
  );
  return {
    schemaVersion: ONBOARDING_SCHEMA_VERSION,
    kind: 'infrastructure-bootstrap',
    mode,
    target: {
      app: 'infrastructure',
      subscriptionId: options.subscription,
      tenantId: options.tenant,
      repository: options.repository ?? ONBOARDING_REPOSITORY,
      repositoryExplicit: options.repository === ONBOARDING_REPOSITORY,
    },
    application: {
      name: 'infrastructure',
      project: 'infrastructure',
      subDomain: '',
      scope: 'infrastructure',
      credentials: 'infrastructure',
      previewEnabled: false,
      cleanupEnabled: false,
      productionEnabled: false,
      environments: {
        preview: null,
        cleanup: null,
        production: null,
        staging: null,
      },
    },
    resources: null,
    bicep: null,
    environments,
    identities,
    federations: identities.map((identity) => ({
      identityName: identity.identityName,
      environment: identity.environment,
      name: identity.federationCredentialName,
      subject: identity.oidc.subject,
      issuer: identity.oidc.issuer,
      audience: identity.oidc.audience,
    })),
    rbac: identities.flatMap((identity) => [
      identity.rbac,
      ...(identity.additionalRbac ?? []),
    ]),
    secrets: identities.map((identity) => ({
      environment: identity.environment,
      identityName: identity.identityName,
      secretNames: { ...identity.secretNames },
    })),
    providerPermissions: provisioningIdentity?.providerPermissions ?? null,
    sharedTokenRisk: {
      required: false,
      acknowledged: options.acknowledgeSharedTokenRisk === true,
      limitation:
        'Infrastructure bootstrap identities do not retrieve SWA deployment tokens; the application SWA resource-wide token limitation remains documented separately.',
    },
    costGuardrails: {
      sku: 'none',
      tier: 'none',
      resourceGroupCount: 0,
      staticWebAppCount: 0,
      dedicatedPreviewResourceCount: 0,
      paidTiersAllowed: false,
      telemetry: null,
      environmentCount: environments.length,
      identityCount: identities.length,
    },
    activation: {
      deployTriggered: false,
      productionActivated: false,
      familyQuestActivated: false,
      stagingEnvironmentCreated: false,
    },
    checks,
  };
}

export function buildOnboardingPlan({
  appName,
  options,
  workspaceRoot = options.workspaceRoot ?? process.cwd(),
}) {
  if (options.infrastructure) {
    return buildInfrastructureBootstrapPlan({ options, workspaceRoot });
  }
  const { mode } = validateOnboardingOptions(options);
  const checks = [];
  const config = loadDeploymentConfig(workspaceRoot);
  const app = getApplication(config, appName);
  validateOnboardingApplication(app, checks);
  const resource = validateResourceTarget(config, app, workspaceRoot);
  const matrix = validateIdentityMatrix(config);
  const matrixEntries = matrix.filter((entry) => entry.app === appName);
  assert(
    matrixEntries.length > 0,
    `Application '${appName}' has no enabled deployment operations to onboard.`,
  );
  assert(
    matrixEntries.every((entry) => entry.operation !== 'staging'),
    `Application '${appName}' has a staging operation; standalone staging onboarding is not authorized.`,
  );
  const environments = matrixEntries.map(desiredEnvironment);
  const identities = buildIdentityPlan({
    app,
    matrixEntries,
    options,
  });
  const scopes = subscriptionScope(options.subscription, resource);
  const bicepBase = buildBicepParameters(config, app, '0000000');
  const stagingEnvironmentPolicy =
    bicepBase.parameters.stagingEnvironmentPolicy ?? 'Enabled';
  const bicep = {
    template: bicepBase.template,
    deploymentName: `${app.name}-onboarding`,
    location: config.infrastructure.location,
    resourceGroup: resource.resourceGroup,
    swaName: resource.swaName,
    parameters: { ...bicepBase.parameters },
  };
  const sharedTokenRiskRequired = identities.some(
    (identity) => identity.permissions.readDeploymentToken === true,
  );
  checks.push(
    'single existing-design SWA and resource group per application',
    'Free-tier SWA and no dedicated preview resources',
    'separate operation identities with least-privilege RBAC',
    'no staging, production activation or deployment trigger',
  );
  return {
    schemaVersion: ONBOARDING_SCHEMA_VERSION,
    kind: 'application',
    mode,
    target: {
      app: app.name,
      subscriptionId: options.subscription,
      tenantId: options.tenant,
      repository: options.repository ?? ONBOARDING_REPOSITORY,
      repositoryExplicit: options.repository === ONBOARDING_REPOSITORY,
    },
    application: {
      name: app.name,
      project: app.project,
      subDomain: app.subDomain,
      credentials: app.credentials,
      previewEnabled: app.preview.enabled,
      cleanupEnabled: app.cleanup.enabled,
      productionEnabled: app.production.enabled,
      environments: {
        preview: app.environments.preview ?? null,
        cleanup: app.environments.cleanup ?? null,
        production: getEnvironmentName(app, 'production'),
        staging: null,
      },
    },
    resources: {
      resourceGroup: {
        name: resource.resourceGroup,
        location: config.infrastructure.location,
        scope: scopes.resourceGroupScope,
      },
      staticWebApp: {
        name: resource.swaName,
        resourceGroup: resource.resourceGroup,
        sku: 'Free',
        tier: 'Free',
        stagingEnvironmentPolicy,
        previewPolicy: app.preview.enabled
          ? 'native-preview-on-same-swa'
          : 'disabled',
        scope: scopes.swaScope,
      },
    },
    bicep,
    environments,
    identities,
    federations: identities.map((identity) => ({
      identityName: identity.identityName,
      environment: identity.environment,
      name: identity.federationCredentialName,
      subject: identity.oidc.subject,
      issuer: identity.oidc.issuer,
      audience: identity.oidc.audience,
    })),
    rbac: identities.map((identity) => identity.rbac),
    secrets: identities.map((identity) => ({
      environment: identity.environment,
      identityName: identity.identityName,
      secretNames: { ...identity.secretNames },
    })),
    sharedTokenRisk: {
      required: sharedTokenRiskRequired,
      acknowledged: options.acknowledgeSharedTokenRisk === true,
      limitation:
        'Azure Static Web Apps deployment tokens are resource-wide and cannot enforce an intra-app preview-to-production boundary on the same SWA.',
    },
    costGuardrails: {
      sku: 'Free',
      tier: 'Free',
      resourceGroupCount: 1,
      staticWebAppCount: 1,
      dedicatedPreviewResourceCount: 0,
      paidTiersAllowed: false,
      telemetry: {
        dailyQuotaGb: bicep.parameters.dailyQuotaGb ?? '-1 (template default)',
        appInsightsSamplingPercentage:
          bicep.parameters.appInsightsSamplingPercentage ??
          '100 (template default)',
      },
    },
    activation: {
      deployTriggered: false,
      productionActivated: false,
      familyQuestActivated: false,
      stagingEnvironmentCreated: false,
    },
    checks,
  };
}

function assertUnique(values, label) {
  assert(
    new Set(values).size === values.length,
    `Onboarding plan has duplicate ${label}.`,
  );
}

function validatePlanTarget(plan) {
  if (plan.mode === 'dry-run') {
    return;
  }
  assert(
    typeof plan.target.subscriptionId === 'string' &&
      plan.target.subscriptionId.length > 0,
    'Live onboarding requires an explicit subscription target.',
  );
  assert(
    plan.target.repositoryExplicit === true &&
      plan.target.repository === ONBOARDING_REPOSITORY,
    `Live onboarding requires explicit trusted repository '${ONBOARDING_REPOSITORY}'.`,
  );
}

function validateActivation(plan) {
  assert(
    !plan.activation.deployTriggered &&
      !plan.activation.productionActivated &&
      !plan.activation.familyQuestActivated &&
      !plan.activation.stagingEnvironmentCreated,
    'Onboarding must not activate deployments, production, Family Quest or staging.',
  );
  assert(
    plan.environments.every(
      (environment) => environment.operation !== 'staging',
    ),
    'Standalone staging environments are not authorized for onboarding.',
  );
}

function validateApplicationPlanSafety(plan) {
  assert(
    plan.resources.staticWebApp.sku === 'Free' &&
      plan.resources.staticWebApp.tier === 'Free',
    'Onboarding only permits Free-tier SWA resources.',
  );
  assert(
    plan.costGuardrails.staticWebAppCount === 1 &&
      plan.costGuardrails.resourceGroupCount === 1 &&
      plan.costGuardrails.dedicatedPreviewResourceCount === 0,
    'Onboarding must provision exactly one SWA/resource group and no dedicated preview resources.',
  );
}

function validateInfrastructurePlanSafety(plan) {
  assert(
    plan.resources === null &&
      plan.bicep === null &&
      plan.costGuardrails.staticWebAppCount === 0 &&
      plan.costGuardrails.resourceGroupCount === 0 &&
      plan.costGuardrails.dedicatedPreviewResourceCount === 0 &&
      plan.costGuardrails.paidTiersAllowed === false,
    'Infrastructure bootstrap must not create application SWA, resource group or paid resources.',
  );
  assert(
    plan.environments.length === 2 &&
      plan.identities.length === 2 &&
      plan.costGuardrails.environmentCount === 2 &&
      plan.costGuardrails.identityCount === 2,
    'Infrastructure bootstrap must configure exactly the two repository infrastructure environments/identities.',
  );
  assert(
    plan.providerPermissions?.requiresSeparateAuthorization === true &&
      plan.providerPermissions.scopes.every((scope) =>
        scope.scope.includes('/resourceGroups/'),
      ),
    'Infrastructure provider permissions must be separately authorized at target resource-group scopes.',
  );
}

function validatePlanSafety(plan) {
  validateActivation(plan);
  if (plan.kind === 'infrastructure-bootstrap') {
    validateInfrastructurePlanSafety(plan);
  } else {
    validateApplicationPlanSafety(plan);
  }
}

function validateCommonIdentity(identity) {
  assert(
    identity.oidc.subject ===
      `repo:${ONBOARDING_REPOSITORY}:environment:${identity.environment}`,
    `Identity '${identity.identityName}' has an incorrect OIDC subject.`,
  );
  assert(
    identity.oidc.issuer === AZURE_IDENTITY_ISSUER &&
      identity.oidc.audience === AZURE_IDENTITY_AUDIENCE,
    `Identity '${identity.identityName}' has an incorrect OIDC issuer/audience.`,
  );
}

function validateApplicationIdentityPlan(identity, plan) {
  assert(
    identity.permissions.rbacActions.length > 0 &&
      identity.permissions.rbacActions.every(
        (action) =>
          action.startsWith('Microsoft.Web/staticSites/') &&
          !action.includes('*'),
      ),
    `Identity '${identity.identityName}' grants non-SWA or wildcard RBAC actions.`,
  );
  if (identity.operation === 'cleanup') {
    assert(
      identity.permissions.readDeploymentToken === false &&
        !identity.permissions.rbacActions.includes(
          'Microsoft.Web/staticSites/listSecrets/action',
        ),
      `Cleanup identity '${identity.identityName}' must not read deployment tokens.`,
    );
  }
  if (identity.operation === 'production') {
    assert(
      identity.permissions.deletePreviewEnvironment === false &&
        identity.permissions.provisionInfrastructure === false,
      `Production identity '${identity.identityName}' must not delete previews or provision infrastructure.`,
    );
  }
  assert(
    identity.rbac.assignableScope.includes('/resourceGroups/') &&
      identity.rbac.assignmentScope.endsWith(
        `/providers/Microsoft.Web/staticSites/${plan.resources.staticWebApp.name}`,
      ),
    `Identity '${identity.identityName}' RBAC must be scoped to its own app SWA.`,
  );
}

function validateInfrastructureActions(actions, label, allowWhatIf) {
  assert(
    actions.length > 0 &&
      actions.every(
        (action) =>
          !action.includes('*') &&
          !/\/(?:delete|listSecrets|roleAssignments|servicePrincipals)\//i.test(
            action,
          ) &&
          !/^Microsoft\.(?:Authorization|Graph)\//i.test(action) &&
          (allowWhatIf ||
            (!action.endsWith('/whatIf/action') &&
              !action.endsWith('/validate/action'))),
      ),
    `${label} contains forbidden or over-privileged actions.`,
  );
}

function validateInfrastructureIdentityPlan(identity, plan) {
  assert(
    identity.permissions.readDeploymentToken === false &&
      identity.permissions.deletePreviewEnvironment === false,
    `Infrastructure identity '${identity.identityName}' must not access SWA tokens or preview deletion.`,
  );
  if (identity.operation === 'what-if') {
    assert(
      identity.permissions.provisionInfrastructure === false &&
        identity.permissions.validationLevel ===
          INFRASTRUCTURE_WHAT_IF_VALIDATION_LEVEL &&
        identity.permissions.minimumAzureCliVersion ===
          INFRASTRUCTURE_MINIMUM_AZURE_CLI_VERSION,
      'What-if identity must use ProviderNoRbac and supported Azure CLI version without provisioning.',
    );
    validateInfrastructureActions(
      identity.permissions.rbacActions,
      `What-if identity '${identity.identityName}'`,
      true,
    );
    assert(
      identity.permissions.rbacActions.every(
        (action) =>
          action.endsWith('/read') ||
          action.endsWith('/whatIf/action') ||
          action.endsWith('/validate/action'),
      ) &&
        identity.rbac.assignmentScope.startsWith('/subscriptions/') &&
        identity.rbac.assignmentScope.split('/').length === 3,
      'What-if identity must have management-plane read-only subscription access.',
    );
    return;
  }
  assert(
    identity.permissions.provisionInfrastructure === true &&
      identity.permissions.rbacActions.includes(
        'Microsoft.Resources/subscriptions/resourceGroups/write',
      ) &&
      identity.permissions.rbacActions.includes(
        'Microsoft.Resources/deployments/write',
      ),
    'Provisioning identity requires narrow resource-group/deployment subscription permissions.',
  );
  validateInfrastructureActions(
    identity.permissions.rbacActions,
    `Provisioning identity '${identity.identityName}'`,
    true,
  );
  assert(
    identity.rbac.assignmentScope.startsWith('/subscriptions/') &&
      identity.rbac.assignmentScope.split('/').length === 3,
    'Provisioning subscription role must be scoped to the explicit subscription.',
  );
  if (plan.providerPermissions?.authorized === true) {
    assert(
      identity.additionalRbac.length === plan.providerPermissions.scopes.length,
      'Authorized provider permissions require exact additional RBAC bindings.',
    );
    for (const binding of identity.additionalRbac) {
      assert(
        binding.environment === 'azure-provisioning' &&
          binding.assignmentScope === binding.assignableScope &&
          binding.assignmentScope.includes('/resourceGroups/'),
        'Provider RBAC bindings must be scoped to target resource groups.',
      );
      validateInfrastructureActions(
        binding.actions,
        `Provider RBAC '${binding.roleName}'`,
        false,
      );
    }
  } else {
    assert(
      !identity.additionalRbac || identity.additionalRbac.length === 0,
      'Provider permissions require explicit separate authorization.',
    );
  }
}

function validateIdentityPlan(identity, plan) {
  validateCommonIdentity(identity);
  if (plan.kind === 'infrastructure-bootstrap') {
    validateInfrastructureIdentityPlan(identity, plan);
  } else {
    validateApplicationIdentityPlan(identity, plan);
  }
}

export function validateOnboardingPlan(plan) {
  assert(
    plan.schemaVersion === ONBOARDING_SCHEMA_VERSION,
    'Unsupported onboarding plan schema.',
  );
  validatePlanTarget(plan);
  if (plan.mode === 'apply' && plan.sharedTokenRisk.required === true) {
    assert(
      plan.sharedTokenRisk.acknowledged === true,
      `--apply requires explicit acknowledgment of the resource-wide SWA token limitation via ${ONBOARDING_SHARED_TOKEN_ACK_FLAG}.`,
    );
  }
  validatePlanSafety(plan);
  assertUnique(
    plan.environments.map((environment) => environment.name),
    'environment',
  );
  assertUnique(
    plan.identities.map((identity) => identity.identityName),
    'identity',
  );
  assertUnique(
    plan.identities.map((identity) => identity.oidc.subject),
    'OIDC subject',
  );
  assertUnique(
    plan.identities.flatMap((identity) => Object.values(identity.secretNames)),
    'secret name',
  );
  for (const identity of plan.identities) {
    validateIdentityPlan(identity, plan);
  }
  return { valid: true, mode: plan.mode };
}
