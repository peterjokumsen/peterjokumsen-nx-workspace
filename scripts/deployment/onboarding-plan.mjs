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
  validateIdentityMatrix,
} from './identities.mjs';

export const ONBOARDING_SCHEMA_VERSION = 1;
export const ONBOARDING_REPOSITORY = EXPECTED_REPOSITORY;
export const ONBOARDING_SHARED_TOKEN_ACK_FLAG =
  '--acknowledge-shared-token-risk';
export const FAMILY_QUEST_APP = 'family-quest';

const VALUE_FLAGS = new Set([
  'app',
  'subscription',
  'repository',
  'tenant',
  'workspace-root',
]);
const BOOLEAN_FLAGS = new Set([
  'apply',
  'preflight',
  'what-if',
  'acknowledge-shared-token-risk',
  'help',
]);
const BOOLEAN_OPTION_KEYS = Object.freeze({
  apply: 'apply',
  preflight: 'preflight',
  'what-if': 'whatIf',
  'acknowledge-shared-token-risk': 'acknowledgeSharedTokenRisk',
  help: 'help',
});
const VALUE_OPTION_KEYS = Object.freeze({
  app: 'app',
  subscription: 'subscription',
  repository: 'repository',
  tenant: 'tenant',
  'workspace-root': 'workspaceRoot',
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
    app: options.app,
    subscription: options.subscription ?? null,
    repository: options.repository ?? null,
    tenant: options.tenant ?? null,
    workspaceRoot: options.workspaceRoot ?? cwd,
    apply: options.apply === true,
    preflight: options.preflight === true,
    whatIf: options.whatIf === true,
    acknowledgeSharedTokenRisk: options.acknowledgeSharedTokenRisk === true,
    help: options.help === true,
  };
}

export function onboardingUsage() {
  return [
    'Usage: pnpm run deployment:setup -- --app <registered-app> [options]',
    '',
    'Default mode is a credential-free local dry-run plan. Live operations require',
    '--subscription and an explicit trusted --repository.',
    '',
    'Options:',
    '  --app <name>                         Registered application to onboard (required)',
    '  --subscription <id-or-name>          Explicit Azure subscription target',
    '  --repository <owner/repo>            Explicit trusted repository context',
    '  --tenant <id>                        Optional tenant expectation for live checks',
    '  --workspace-root <path>              Workspace root (default: cwd)',
    '  --preflight                          Read-only Azure/GitHub preflight',
    '  --what-if                            Read-only Azure preflight plus Bicep what-if',
    '  --apply                              Execute approved onboarding mutations',
    `  --acknowledge-shared-token-risk      Required for --apply (${ONBOARDING_SHARED_TOKEN_ACK_FLAG})`,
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
  assert(
    typeof options.app === 'string' && /^[a-z0-9-]+$/.test(options.app),
    '--app <registered-app> is required.',
  );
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
  const resourceGroupScope = `/subscriptions/${subscription}/resourceGroups/${resource.resourceGroup}`;
  return {
    subscription,
    resourceGroupScope,
    swaScope: `${resourceGroupScope}/providers/Microsoft.Web/staticSites/${resource.swaName}`,
  };
}

function roleNameFor(entry) {
  return `${entry.app}-${entry.operation}-swa-deployer`;
}

function buildRbac(entry, scopes) {
  const roleDefinitionGuid = deterministicGuid(
    `static-web-app-role:${entry.app}:${entry.operation}`,
  );
  return {
    environment: entry.environment,
    app: entry.app,
    operation: entry.operation,
    identityName: entry.identityName,
    roleName: roleNameFor(entry),
    roleDefinitionGuid,
    roleDefinitionId: `/subscriptions/${scopes.subscription}/providers/Microsoft.Authorization/roleDefinitions/${roleDefinitionGuid}`,
    assignableScope: scopes.resourceGroupScope,
    assignmentScope: scopes.swaScope,
    actions: [...entry.permissions.rbacActions],
  };
}

function desiredEnvironment(entry) {
  return {
    name: entry.environment,
    app: entry.app,
    operation: entry.operation,
    protection: entry.protection,
    automatic: entry.protection !== 'protected',
    waitTimerMinutes: 0,
    reviewers: [],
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
      permissions: {
        ...entry.permissions,
        rbacActions: [...entry.permissions.rbacActions],
      },
      rbac,
    };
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

export function buildOnboardingPlan({
  appName,
  options,
  workspaceRoot = options.workspaceRoot ?? process.cwd(),
}) {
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

function validatePlanSafety(plan) {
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
  assert(
    plan.environments.every(
      (environment) => environment.operation !== 'staging',
    ),
    'Standalone staging environments are not authorized for onboarding.',
  );
  assert(
    !plan.activation.deployTriggered &&
      !plan.activation.productionActivated &&
      !plan.activation.familyQuestActivated &&
      !plan.activation.stagingEnvironmentCreated,
    'Onboarding must not activate deployments, production, Family Quest or staging.',
  );
}

function validateIdentityPlan(identity, plan) {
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

export function validateOnboardingPlan(plan) {
  assert(
    plan.schemaVersion === ONBOARDING_SCHEMA_VERSION,
    'Unsupported onboarding plan schema.',
  );
  validatePlanTarget(plan);
  if (plan.mode === 'apply') {
    assert(
      plan.sharedTokenRisk.required === true &&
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
