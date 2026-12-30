function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function normalize(value) {
  return String(value ?? '').toLowerCase();
}

function getRbacBindings(identity) {
  return [identity.rbac, ...(identity.additionalRbac ?? [])];
}

function sameSet(left, right) {
  if (left.length !== right.length) {
    return false;
  }
  const sortedLeft = [...left].sort((a, b) => a.localeCompare(b));
  const sortedRight = [...right].sort((a, b) => a.localeCompare(b));
  return sortedLeft.every((value, index) => value === sortedRight[index]);
}

function matchesBranchPattern(pattern, branch) {
  return pattern === branch || pattern === '*';
}

function environmentRules(environment) {
  return Array.isArray(environment?.protection_rules)
    ? environment.protection_rules
    : [];
}

function reviewerCount(environment) {
  const rule = environmentRules(environment).find(
    (entry) => entry?.type === 'required_reviewers',
  );
  return Array.isArray(rule?.reviewers) ? rule.reviewers.length : 0;
}

function waitTimerMinutes(environment) {
  const rule = environmentRules(environment).find(
    (entry) => entry?.type === 'wait_timer',
  );
  const value = Number(rule?.wait_timer ?? rule?.waitTimer ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function validateExistingEnvironment(desired, environment, branchPolicies) {
  const errors = [];
  const reviewers = reviewerCount(environment);
  const waitTimer = waitTimerMinutes(environment);
  if (desired.protection === 'automatic' && reviewers > 0) {
    errors.push(
      `Existing environment '${desired.name}' has required reviewers but '${desired.operation}' must remain automatic; preserving rules, resolve manually.`,
    );
  }
  if (desired.protection === 'automatic' && waitTimer > 0) {
    errors.push(
      `Existing environment '${desired.name}' has a wait timer but '${desired.operation}' must remain automatic; preserving rules, resolve manually.`,
    );
  }
  if (desired.protection === 'protected' && reviewers === 0) {
    errors.push(
      `Protected environment '${desired.name}' is missing required reviewers; preserve/configure owner protection manually.`,
    );
  }
  const branchPolicy = environment.deployment_branch_policy;
  if (branchPolicy?.custom_branch_policies === true) {
    const allowed = Array.isArray(branchPolicies)
      ? branchPolicies.some((policy) =>
          matchesBranchPattern(policy?.name, 'main'),
        )
      : false;
    if (!allowed) {
      errors.push(
        `Existing environment '${desired.name}' custom deployment branch policy does not allow 'main'; preserving rules.`,
      );
    }
  }
  return errors;
}

function isRepositoryFallbackSecret(name, expectedNames) {
  if (expectedNames.has(name)) {
    return true;
  }
  if (/^(?:AZURE|FAMILY_QUEST_AZURE)_/.test(name)) {
    return true;
  }
  return /^[A-Z0-9_]+_AZURE_(?:CLIENT_ID|TENANT_ID|SUBSCRIPTION_ID)$/.test(
    name,
  );
}

function evaluateAccount(plan, account, conflicts) {
  if (
    normalize(account?.subscriptionId) !== normalize(plan.target.subscriptionId)
  ) {
    conflicts.push(
      `Azure account subscription '${String(account?.subscriptionId)}' does not match explicit target '${plan.target.subscriptionId}'.`,
    );
  }
  if (
    plan.target.tenantId &&
    normalize(account?.tenantId) !== normalize(plan.target.tenantId)
  ) {
    conflicts.push(
      `Azure account tenant '${String(account?.tenantId)}' does not match explicit tenant '${plan.target.tenantId}'.`,
    );
  }
}

function evaluateResourceGroup(desiredGroup, group, conflicts) {
  if (!group) {
    return false;
  }
  if (
    group.location &&
    normalize(group.location) !== normalize(desiredGroup.location)
  ) {
    conflicts.push(
      `Existing resource group '${desiredGroup.name}' location '${group.location}' conflicts with '${desiredGroup.location}'.`,
    );
    return false;
  }
  if (group.id && normalize(group.id) !== normalize(desiredGroup.scope)) {
    conflicts.push(
      `Existing resource group '${desiredGroup.name}' id '${group.id}' is not the registered scope '${desiredGroup.scope}'.`,
    );
    return false;
  }
  return true;
}

function evaluateStaticWebApp(desiredSwa, desiredGroup, group, swa, conflicts) {
  if (!swa) {
    return false;
  }
  let compatible = true;
  if (swa.skuName !== 'Free' || (swa.skuTier ?? 'Free') !== 'Free') {
    conflicts.push(
      `Existing SWA '${desiredSwa.name}' uses non-Free SKU '${String(swa.skuName)}/${String(swa.skuTier ?? '')}'; onboarding only permits Free tier.`,
    );
    compatible = false;
  }
  if (swa.stagingEnvironmentPolicy !== desiredSwa.stagingEnvironmentPolicy) {
    conflicts.push(
      `Existing SWA '${desiredSwa.name}' stagingEnvironmentPolicy '${String(swa.stagingEnvironmentPolicy)}' conflicts with registered '${desiredSwa.stagingEnvironmentPolicy}'; refusing to overwrite.`,
    );
    compatible = false;
  }
  if (!group) {
    conflicts.push(
      `SWA '${desiredSwa.name}' exists without its expected resource group '${desiredGroup.name}'.`,
    );
    compatible = false;
  }
  return compatible;
}

function evaluateResources(plan, state, actions, conflicts, reuse) {
  const desiredGroup = plan.resources.resourceGroup;
  const desiredSwa = plan.resources.staticWebApp;
  const groupCompatible = evaluateResourceGroup(
    desiredGroup,
    state.resourceGroup,
    conflicts,
  );
  const swaCompatible = evaluateStaticWebApp(
    desiredSwa,
    desiredGroup,
    state.resourceGroup,
    state.staticWebApp,
    conflicts,
  );
  if (groupCompatible) {
    reuse.push(`resourceGroup:${desiredGroup.name}`);
  }
  if (swaCompatible && groupCompatible) {
    reuse.push(`staticWebApp:${desiredSwa.name}`);
  }
  if (!swaCompatible) {
    actions.push({ type: 'deploy_bicep', bicep: plan.bicep });
  }
}

function evaluateRepositorySecrets(plan, state, conflicts) {
  const expectedNames = new Set(
    plan.secrets.flatMap((entry) => Object.values(entry.secretNames)),
  );
  for (const name of state.github.repositorySecrets) {
    if (isRepositoryFallbackSecret(name, expectedNames)) {
      conflicts.push(
        `Repository-level secret '${name}' conflicts with environment-scoped credential policy; remove after owner review.`,
      );
    }
  }
}

function environmentConfiguration(desired) {
  return {
    wait_timer: 0,
    prevent_self_review: false,
    deployment_branch_policy: {
      protected_branches: false,
      custom_branch_policies: true,
    },
  };
}

function evaluateEnvironments(plan, state, actions, conflicts, reuse) {
  const existing = new Map(
    state.github.environments.map((environment) => [
      environment.name,
      environment,
    ]),
  );
  for (const desired of plan.environments) {
    const environment = existing.get(desired.name);
    if (!environment) {
      if (
        desired.protection === 'protected' &&
        (!Array.isArray(desired.reviewers) || desired.reviewers.length === 0)
      ) {
        conflicts.push(
          `Protected environment '${desired.name}' must be created with owner-configured required reviewers before onboarding; preserving fail-closed protection.`,
        );
        continue;
      }
      actions.push(
        {
          type: 'create_environment',
          environment: desired.name,
          configuration: environmentConfiguration(desired),
          ...(desired.protection === 'protected'
            ? { reviewerLogins: [...desired.reviewers] }
            : {}),
        },
        {
          type: 'create_branch_policy',
          environment: desired.name,
          branch: 'main',
        },
      );
      continue;
    }
    const errors = validateExistingEnvironment(
      desired,
      environment,
      state.github.branchPolicies[desired.name] ?? [],
    );
    conflicts.push(...errors);
    if (errors.length === 0) {
      reuse.push(`environment:${desired.name}`);
    }
  }
}

function matchesFederation(credential, desired) {
  const audiences = Array.isArray(credential?.audiences)
    ? credential.audiences
    : [];
  return (
    credential?.issuer === desired.issuer &&
    credential?.subject === desired.subject &&
    audiences.length === 1 &&
    audiences[0] === desired.audiences[0]
  );
}

function evaluateFederatedCredential(
  identity,
  existingCredentials,
  actions,
  conflicts,
  reuse,
) {
  const desired = {
    name: identity.federationCredentialName,
    issuer: identity.oidc.issuer,
    subject: identity.oidc.subject,
    audiences: [identity.oidc.audience],
  };
  const sameName = existingCredentials.find(
    (credential) => credential.name === desired.name,
  );
  if (sameName) {
    if (matchesFederation(sameName, desired)) {
      reuse.push(`federatedCredential:${identity.identityName}`);
      return;
    }
    conflicts.push(
      `Federated credential '${desired.name}' for '${identity.identityName}' conflicts with the exact environment-bound OIDC subject/issuer/audience; preserving existing configuration.`,
    );
    return;
  }
  if (
    existingCredentials.some((credential) =>
      matchesFederation(credential, desired),
    )
  ) {
    reuse.push(`federatedCredential:${identity.identityName}`);
    return;
  }
  if (
    existingCredentials.some(
      (credential) => credential.subject === desired.subject,
    )
  ) {
    conflicts.push(
      `Identity '${identity.identityName}' has a conflicting federated credential for subject '${desired.subject}'; preserve manual review.`,
    );
    return;
  }
  actions.push({
    type: 'create_federated_credential',
    identityName: identity.identityName,
    environment: identity.environment,
    credential: desired,
  });
}

function validateRoleDefinition(
  identity,
  binding,
  definitions,
  actions,
  conflicts,
  reuse,
) {
  if (definitions.length === 0) {
    actions.push({
      type: 'create_role_definition',
      identityName: identity.identityName,
      roleDefinition: {
        name: binding.roleDefinitionGuid,
        displayName: binding.roleName,
        description: `Least-privilege ${binding.operation} role for ${binding.app}.`,
        actions: [...binding.actions],
        assignableScopes: [binding.assignableScope],
      },
    });
    return;
  }
  if (definitions.length > 1) {
    conflicts.push(
      `Multiple custom role definitions found for '${binding.roleName}'; refusing ambiguous RBAC state.`,
    );
    return;
  }
  const definition = definitions[0];
  const valid =
    definition.isCustom !== false &&
    sameSet(definition.actions ?? [], binding.actions) &&
    sameSet(definition.assignableScopes ?? [], [binding.assignableScope]);
  if (!valid) {
    conflicts.push(
      `Existing role definition '${binding.roleName}' conflicts with least-privilege actions/assignable scope for '${identity.identityName}'; preserving existing role.`,
    );
    return;
  }
  reuse.push(
    `roleDefinition:${identity.identityName}:${binding.roleDefinitionGuid}`,
  );
}

function isExpectedAssignment(assignment, binding) {
  return (
    normalize(assignment.roleDefinitionId) ===
      normalize(binding.roleDefinitionId) &&
    normalize(assignment.scope) === normalize(binding.assignmentScope)
  );
}

function evaluateRoleAssignments(
  identity,
  bindings,
  assignments,
  actions,
  conflicts,
  reuse,
) {
  const unexpected = assignments.filter(
    (assignment) =>
      !bindings.some((binding) => isExpectedAssignment(assignment, binding)),
  );
  if (unexpected.length > 0) {
    conflicts.push(
      `Identity '${identity.identityName}' has unexpected RBAC assignment(s) (${unexpected
        .map(
          (assignment) => `${assignment.scope}:${assignment.roleDefinitionId}`,
        )
        .join(
          ', ',
        )}); cross-resource or broader authorization conflicts with least privilege.`,
    );
    return;
  }
  for (const binding of bindings) {
    if (
      assignments.some((assignment) =>
        isExpectedAssignment(assignment, binding),
      )
    ) {
      reuse.push(
        `roleAssignment:${identity.identityName}:${binding.roleDefinitionGuid}`,
      );
      continue;
    }
    actions.push({
      type: 'create_role_assignment',
      identityName: identity.identityName,
      roleDefinitionId: binding.roleDefinitionId,
      scope: binding.assignmentScope,
    });
  }
}

function evaluateSecrets(
  identity,
  existingIdentity,
  environmentSecretNames,
  actions,
  conflicts,
  reuse,
) {
  for (const [kind, secretName] of Object.entries(identity.secretNames)) {
    const exists = environmentSecretNames.has(secretName);
    if (exists) {
      if (!existingIdentity) {
        conflicts.push(
          `Existing secret '${secretName}' in environment '${identity.environment}' conflicts with the missing identity '${identity.identityName}'; resolve manually instead of overwriting.`,
        );
      } else {
        reuse.push(`secret:${identity.environment}/${secretName}`);
      }
      continue;
    }
    actions.push({
      type: 'set_environment_secret',
      identityName: identity.identityName,
      environment: identity.environment,
      name: secretName,
      secretKind: kind,
    });
  }
}

function evaluateIdentity({
  identity,
  identityState,
  roleDefinitions,
  reposSecretNamesByEnvironment,
  actions,
  conflicts,
  reuse,
}) {
  const registrations = identityState.appRegistrations;
  if (registrations.length > 1) {
    conflicts.push(
      `Multiple Entra app registrations found for '${identity.identityName}'; refusing duplicate identity state.`,
    );
    return;
  }
  const appRegistration = registrations.length === 1 ? registrations[0] : null;
  const bindings = getRbacBindings(identity);
  if (!appRegistration) {
    actions.push(
      {
        type: 'create_app_registration',
        identityName: identity.identityName,
        displayName: identity.identityName,
        environment: identity.environment,
      },
      {
        type: 'create_service_principal',
        identityName: identity.identityName,
        environment: identity.environment,
      },
    );
    evaluateFederatedCredential(identity, [], actions, conflicts, reuse);
    for (const binding of bindings) {
      validateRoleDefinition(
        identity,
        binding,
        roleDefinitions[binding.roleDefinitionGuid] ?? [],
        actions,
        conflicts,
        reuse,
      );
      actions.push({
        type: 'create_role_assignment',
        identityName: identity.identityName,
        roleDefinitionId: binding.roleDefinitionId,
        scope: binding.assignmentScope,
      });
    }
    evaluateSecrets(
      identity,
      false,
      reposSecretNamesByEnvironment.get(identity.environment) ?? new Set(),
      actions,
      conflicts,
      reuse,
    );
    return;
  }
  reuse.push(`identity:${identity.identityName}`);
  const principals = identityState.servicePrincipals;
  if (principals.length > 1) {
    conflicts.push(
      `Multiple service principals found for '${identity.identityName}'; refusing duplicate identity state.`,
    );
  } else if (principals.length === 0) {
    actions.push({
      type: 'create_service_principal',
      identityName: identity.identityName,
      environment: identity.environment,
    });
  } else {
    reuse.push(`servicePrincipal:${identity.identityName}`);
  }
  evaluateFederatedCredential(
    identity,
    identityState.federatedCredentials,
    actions,
    conflicts,
    reuse,
  );
  for (const binding of bindings) {
    validateRoleDefinition(
      identity,
      binding,
      roleDefinitions[binding.roleDefinitionGuid] ?? [],
      actions,
      conflicts,
      reuse,
    );
  }
  if (principals.length === 0) {
    for (const binding of bindings) {
      actions.push({
        type: 'create_role_assignment',
        identityName: identity.identityName,
        roleDefinitionId: binding.roleDefinitionId,
        scope: binding.assignmentScope,
      });
    }
  } else if (principals.length === 1) {
    evaluateRoleAssignments(
      identity,
      bindings,
      identityState.roleAssignments,
      actions,
      conflicts,
      reuse,
    );
  }
  evaluateSecrets(
    identity,
    true,
    reposSecretNamesByEnvironment.get(identity.environment) ?? new Set(),
    actions,
    conflicts,
    reuse,
  );
}

async function collectResources({ plan, adapter }) {
  const subscriptionId = plan.target.subscriptionId;
  const resourceGroup = plan.resources?.resourceGroup
    ? await adapter.showResourceGroup({
        subscriptionId,
        name: plan.resources.resourceGroup.name,
      })
    : null;
  const staticWebApp = plan.resources?.staticWebApp
    ? await adapter.showStaticWebApp({
        subscriptionId,
        resourceGroup: plan.resources.resourceGroup.name,
        name: plan.resources.staticWebApp.name,
      })
    : null;
  return { resourceGroup, staticWebApp };
}

async function collectGithubState({ plan, adapter }) {
  const repository = plan.target.repository;
  const environments = await adapter.listEnvironments({ repository });
  const branchPolicies = {};
  for (const environment of environments) {
    if (environment.deployment_branch_policy?.custom_branch_policies === true) {
      branchPolicies[environment.name] = await adapter.listBranchPolicies({
        repository,
        environment: environment.name,
      });
    }
  }
  const repositorySecrets = await adapter.listRepositorySecrets({
    repository,
  });
  const environmentSecrets = {};
  for (const desired of plan.environments) {
    const exists = environments.some(
      (environment) => environment.name === desired.name,
    );
    environmentSecrets[desired.name] = exists
      ? await adapter.listEnvironmentSecrets({
          repository,
          environment: desired.name,
        })
      : [];
  }
  return {
    repository,
    environments,
    branchPolicies,
    repositorySecrets,
    environmentSecrets,
  };
}

async function collectRoleDefinitions({ identities, adapter }) {
  const roleDefinitions = {};
  for (const identity of identities) {
    for (const binding of getRbacBindings(identity)) {
      roleDefinitions[binding.roleDefinitionGuid] =
        await adapter.listRoleDefinitions({
          roleDefinitionGuid: binding.roleDefinitionGuid,
        });
    }
  }
  return roleDefinitions;
}

async function collectIdentityState({ identity, adapter, roleDefinitions }) {
  const appRegistrations = await adapter.listAppRegistrations({
    displayName: identity.identityName,
  });
  const appRegistration =
    appRegistrations.length === 1 ? appRegistrations[0] : null;
  let servicePrincipals = [];
  let federatedCredentials = [];
  let roleAssignments = [];
  if (appRegistration) {
    servicePrincipals = await adapter.listServicePrincipals({
      appId: appRegistration.appId,
    });
    federatedCredentials = await adapter.listFederatedCredentials({
      appObjectId: appRegistration.id ?? appRegistration.appId,
    });
    if (servicePrincipals.length === 1) {
      roleAssignments = await adapter.listRoleAssignments({
        principalId: servicePrincipals[0].id,
      });
    }
  }
  return {
    identityName: identity.identityName,
    appRegistrations,
    appRegistration,
    servicePrincipals,
    federatedCredentials,
    roleAssignments,
    roleDefinitions: Object.fromEntries(
      getRbacBindings(identity).map((binding) => [
        binding.roleDefinitionGuid,
        roleDefinitions[binding.roleDefinitionGuid] ?? [],
      ]),
    ),
  };
}

export async function collectOnboardingState({ plan, adapter }) {
  const account = await adapter.getAccount({
    subscriptionId: plan.target.subscriptionId,
  });
  const { resourceGroup, staticWebApp } = await collectResources({
    plan,
    adapter,
  });
  const github = await collectGithubState({ plan, adapter });
  const roleDefinitions = await collectRoleDefinitions({
    identities: plan.identities,
    adapter,
  });
  const identities = {};
  for (const identity of plan.identities) {
    identities[identity.identityName] = await collectIdentityState({
      identity,
      adapter,
      roleDefinitions,
    });
  }
  return { account, resourceGroup, staticWebApp, github, identities };
}

export function createOnboardingExecution({ plan, state }) {
  const actions = [];
  const conflicts = [];
  const reuse = [];
  evaluateAccount(plan, state.account, conflicts);
  if (plan.kind !== 'infrastructure-bootstrap') {
    evaluateResources(plan, state, actions, conflicts, reuse);
  }
  evaluateRepositorySecrets(plan, state, conflicts);
  evaluateEnvironments(plan, state, actions, conflicts, reuse);
  const environmentSecretNames = new Map(
    plan.environments.map((environment) => [
      environment.name,
      new Set(state.github.environmentSecrets[environment.name] ?? []),
    ]),
  );
  for (const identity of plan.identities) {
    const identityState = state.identities[identity.identityName];
    assert(
      identityState,
      `Missing observed state for identity '${identity.identityName}'.`,
    );
    evaluateIdentity({
      identity,
      identityState,
      roleDefinitions: identityState.roleDefinitions ?? {},
      reposSecretNamesByEnvironment: environmentSecretNames,
      actions,
      conflicts,
      reuse,
    });
  }
  return {
    valid: conflicts.length === 0,
    conflicts,
    actions,
    reuse,
    preflight: {
      account: {
        subscriptionId: state.account?.subscriptionId ?? null,
        tenantId: state.account?.tenantId ?? null,
        name: state.account?.name ?? null,
      },
      resourceGroup: state.resourceGroup
        ? {
            exists: true,
            name: state.resourceGroup.name,
            location: state.resourceGroup.location ?? null,
          }
        : { exists: false },
      staticWebApp: state.staticWebApp
        ? {
            exists: true,
            name: state.staticWebApp.name,
            sku: `${state.staticWebApp.skuName}/${state.staticWebApp.skuTier ?? 'Free'}`,
            stagingEnvironmentPolicy:
              state.staticWebApp.stagingEnvironmentPolicy ?? null,
          }
        : { exists: false },
      environments: {
        existing: state.github.environments
          .map((environment) => environment.name)
          .sort(),
        missing: plan.environments
          .map((environment) => environment.name)
          .filter(
            (name) =>
              !state.github.environments.some(
                (environment) => environment.name === name,
              ),
          )
          .sort(),
      },
      repositorySecrets: {
        count: state.github.repositorySecrets.length,
      },
      identityCount: plan.identities.length,
    },
  };
}

export function verifyOnboardingState({ plan, state }) {
  const verification = createOnboardingExecution({ plan, state });
  return {
    valid: verification.valid && verification.actions.length === 0,
    remainingActions: verification.actions,
    conflicts: verification.conflicts,
    reuse: verification.reuse,
    preflight: verification.preflight,
  };
}

export async function verifyOnboarding({ plan, adapter }) {
  const state = await collectOnboardingState({ plan, adapter });
  return verifyOnboardingState({ plan, state });
}
