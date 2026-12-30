import { verifyOnboarding } from './onboarding-state.mjs';

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

export function onboardingResumeCommand(plan) {
  const target =
    plan.kind === 'infrastructure-bootstrap'
      ? ['--infrastructure']
      : [`--app ${plan.target.app}`, '--acknowledge-shared-token-risk'];
  return [
    'pnpm run deployment:setup --',
    ...target,
    `--subscription ${plan.target.subscriptionId}`,
    `--repository ${plan.target.repository}`,
    '--apply',
  ].join(' ');
}

function redactedAction(action) {
  if (action.type === 'deploy_bicep') {
    return {
      type: action.type,
      deploymentName: action.bicep.deploymentName,
      template: action.bicep.template,
    };
  }
  if (action.type === 'create_federated_credential') {
    return {
      type: action.type,
      identityName: action.identityName,
      environment: action.environment,
      credentialName: action.credential.name,
    };
  }
  if (action.type === 'create_role_definition') {
    return {
      type: action.type,
      identityName: action.identityName,
      roleDefinitionName: action.roleDefinition.displayName,
    };
  }
  if (action.type === 'create_role_assignment') {
    return {
      type: action.type,
      identityName: action.identityName,
      scope: action.scope,
    };
  }
  if (action.type === 'set_environment_secret') {
    return {
      type: action.type,
      identityName: action.identityName,
      environment: action.environment,
      name: action.name,
    };
  }
  return { ...action };
}

function createRuntimeState({ plan, state }) {
  const identities = new Map();
  for (const identity of plan.identities) {
    const observed = state.identities[identity.identityName];
    const appRegistration = observed?.appRegistration ?? null;
    const servicePrincipal = observed?.servicePrincipals?.[0] ?? null;
    identities.set(identity.identityName, {
      appId: appRegistration?.appId ?? null,
      appObjectId: appRegistration?.id ?? appRegistration?.appId ?? null,
      principalId: servicePrincipal?.id ?? null,
    });
  }
  return { identities };
}

function requireIdentity(runtime, identityName) {
  const identity = runtime.identities.get(identityName);
  assert(identity, `Missing runtime identity '${identityName}'.`);
  return identity;
}

function secretValueFor({ plan, state, runtime, action }) {
  const identity = requireIdentity(runtime, action.identityName);
  assert(
    typeof identity.appId === 'string' && identity.appId.length > 0,
    `Identity '${action.identityName}' has no client id for secret '${action.name}'.`,
  );
  assert(
    typeof state.account?.tenantId === 'string' &&
      state.account.tenantId.length > 0,
    'Azure tenant id is required to set environment secrets.',
  );
  assert(
    typeof state.account?.subscriptionId === 'string' &&
      state.account.subscriptionId.length > 0 &&
      state.account.subscriptionId.toLowerCase() ===
        String(plan.target.subscriptionId).toLowerCase(),
    'Azure subscription id is required to set environment secrets.',
  );
  if (action.secretKind === 'clientId') {
    return identity.appId;
  }
  if (action.secretKind === 'tenantId') {
    return state.account.tenantId;
  }
  if (action.secretKind === 'subscriptionId') {
    return state.account.subscriptionId;
  }
  throw new Error(`Unknown secret kind '${String(action.secretKind)}'.`);
}

async function resolveReviewerConfiguration(action, adapter) {
  const configuration = { ...action.configuration };
  if (
    !Array.isArray(action.reviewerLogins) ||
    action.reviewerLogins.length === 0
  ) {
    return configuration;
  }
  const reviewers = [];
  for (const login of action.reviewerLogins) {
    const resolved = await adapter.resolveUserId({ login });
    const id = typeof resolved === 'object' ? resolved?.id : resolved;
    assert(
      id !== undefined && id !== null && String(id).length > 0,
      `Unable to resolve GitHub reviewer '${login}'.`,
    );
    reviewers.push({ type: 'User', id });
  }
  return { ...configuration, reviewers };
}

async function performAction({ action, plan, state, runtime, adapter }) {
  const repository = plan.target.repository;
  switch (action.type) {
    case 'deploy_bicep':
      await adapter.deployBicep({
        bicep: plan.bicep,
        subscriptionId: plan.target.subscriptionId,
      });
      return;
    case 'create_environment': {
      const configuration = await resolveReviewerConfiguration(action, adapter);
      await adapter.createEnvironment({
        repository,
        environment: action.environment,
        configuration,
      });
      return;
    }
    case 'create_branch_policy':
      await adapter.createBranchPolicy({
        repository,
        environment: action.environment,
        branch: action.branch,
      });
      return;
    case 'create_app_registration': {
      const created = await adapter.createAppRegistration({
        displayName: action.displayName,
      });
      assert(
        typeof created?.appId === 'string' && created.appId.length > 0,
        `App registration '${action.displayName}' was not assigned an app id.`,
      );
      const identity = requireIdentity(runtime, action.identityName);
      identity.appId = created.appId;
      identity.appObjectId = created.id ?? created.appId;
      return;
    }
    case 'create_service_principal': {
      const identity = requireIdentity(runtime, action.identityName);
      assert(
        identity.appId,
        `Identity '${action.identityName}' has no app id.`,
      );
      const created = await adapter.createServicePrincipal({
        appId: identity.appId,
      });
      assert(
        typeof created?.id === 'string' && created.id.length > 0,
        `Service principal for '${action.identityName}' was not assigned an id.`,
      );
      identity.principalId = created.id;
      return;
    }
    case 'create_federated_credential': {
      const identity = requireIdentity(runtime, action.identityName);
      const appObjectId = identity.appObjectId ?? identity.appId;
      assert(
        appObjectId,
        `Identity '${action.identityName}' has no app object id.`,
      );
      await adapter.createFederatedCredential({
        appObjectId,
        credential: action.credential,
      });
      return;
    }
    case 'create_role_definition':
      await adapter.createRoleDefinition({
        roleDefinition: action.roleDefinition,
      });
      return;
    case 'create_role_assignment': {
      const identity = requireIdentity(runtime, action.identityName);
      assert(
        identity.principalId,
        `Identity '${action.identityName}' has no service principal id for RBAC.`,
      );
      await adapter.createRoleAssignment({
        principalId: identity.principalId,
        roleDefinitionId: action.roleDefinitionId,
        scope: action.scope,
      });
      return;
    }
    case 'set_environment_secret': {
      const value = secretValueFor({ plan, state, runtime, action });
      await adapter.setEnvironmentSecret({
        repository,
        environment: action.environment,
        name: action.name,
        value,
      });
      return;
    }
    default:
      throw new Error(
        `Unsupported onboarding action '${String(action.type)}'.`,
      );
  }
}

function failureResult({ plan, completed, action, error }) {
  return {
    status: 'failed',
    completed,
    failedAction: action ? redactedAction(action) : null,
    error: error instanceof Error ? error.message : String(error),
    resumeCommand: onboardingResumeCommand(plan),
  };
}

export async function executeOnboarding({ plan, execution, state, adapter }) {
  assert(
    execution.valid === true && execution.conflicts.length === 0,
    'Refusing onboarding execution with unresolved preflight conflicts.',
  );
  const runtime = createRuntimeState({ plan, state });
  const completed = [];
  for (const action of execution.actions) {
    try {
      await performAction({ action, plan, state, runtime, adapter });
      completed.push({ ...redactedAction(action), status: 'completed' });
    } catch (error) {
      return failureResult({ plan, completed, action, error });
    }
  }
  let verification;
  try {
    verification = await verifyOnboarding({ plan, adapter });
  } catch (error) {
    return failureResult({ plan, completed, action: null, error });
  }
  if (!verification.valid) {
    return {
      status: 'verification_failed',
      completed,
      verification: {
        valid: false,
        remainingActions: verification.remainingActions.map(redactedAction),
        conflicts: verification.conflicts,
      },
      resumeCommand: onboardingResumeCommand(plan),
    };
  }
  return {
    status: 'completed',
    completed,
    reused: verification.reuse,
    verification: {
      valid: true,
      remainingActions: 0,
      conflicts: [],
      account: verification.preflight.account,
      resourceGroup: verification.preflight.resourceGroup,
      staticWebApp: verification.preflight.staticWebApp,
      environments: verification.preflight.environments,
      identityCount: verification.preflight.identityCount,
    },
  };
}
