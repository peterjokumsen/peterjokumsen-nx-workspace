#!/usr/bin/env node
import { runCliMain } from '../ci/cli-args.mjs';
import { createCliOnboardingAdapter } from './onboarding-adapters.mjs';
import { executeOnboarding } from './onboarding-execute.mjs';
import {
  buildOnboardingPlan,
  onboardingUsage,
  parseOnboardingArgs,
  validateOnboardingOptions,
  validateOnboardingPlan,
} from './onboarding-plan.mjs';
import {
  collectOnboardingState,
  createOnboardingExecution,
} from './onboarding-state.mjs';

function redactedPlan(plan) {
  return {
    schemaVersion: plan.schemaVersion,
    kind: plan.kind ?? 'application',
    mode: plan.mode,
    target: plan.target,
    application: plan.application,
    resources: plan.resources,
    bicep: plan.bicep,
    environments: plan.environments,
    identities: plan.identities.map((identity) => ({
      environment: identity.environment,
      identityName: identity.identityName,
      operation: identity.operation,
      oidc: identity.oidc,
      secretNames: identity.secretNames,
      permissions: identity.permissions,
      rbac: identity.rbac,
      ...(identity.additionalRbac
        ? { additionalRbac: identity.additionalRbac }
        : {}),
      ...(identity.providerPermissions
        ? { providerPermissions: identity.providerPermissions }
        : {}),
    })),
    ...(plan.providerPermissions
      ? { providerPermissions: plan.providerPermissions }
      : {}),
    sharedTokenRisk: plan.sharedTokenRisk,
    costGuardrails: plan.costGuardrails,
    activation: plan.activation,
    checks: plan.checks,
  };
}

export async function runOnboarding({
  options,
  adapter = createCliOnboardingAdapter(),
}) {
  const { mode } = validateOnboardingOptions(options);
  if (mode === 'help') {
    return { status: 'help', usage: onboardingUsage() };
  }
  const plan = buildOnboardingPlan({
    appName: options.app,
    options,
    workspaceRoot: options.workspaceRoot,
  });
  validateOnboardingPlan(plan);
  if (mode === 'dry-run') {
    return {
      status: 'planned',
      mode,
      plan: redactedPlan(plan),
    };
  }
  const state = await collectOnboardingState({ plan, adapter });
  const execution = createOnboardingExecution({ plan, state });
  if (!execution.valid) {
    return {
      status: 'conflict',
      mode,
      plan: redactedPlan(plan),
      conflicts: execution.conflicts,
      preflight: execution.preflight,
    };
  }
  if (mode === 'preflight') {
    return {
      status: 'ready',
      mode,
      plan: redactedPlan(plan),
      preflight: execution.preflight,
      actions: execution.actions,
      reuse: execution.reuse,
      conflicts: [],
    };
  }
  if (mode === 'what-if') {
    const whatIf =
      plan.kind === 'infrastructure-bootstrap'
        ? {
            skipped: true,
            reason:
              'Infrastructure bootstrap configures repository environments/identities; use application --what-if or the infrastructure what-if workflow for Bicep analysis.',
          }
        : await adapter.runBicepWhatIf({
            bicep: plan.bicep,
            subscriptionId: plan.target.subscriptionId,
          });
    return {
      status: 'ready',
      mode,
      plan: redactedPlan(plan),
      preflight: execution.preflight,
      actions: execution.actions,
      reuse: execution.reuse,
      conflicts: [],
      whatIf,
    };
  }
  const result = await executeOnboarding({
    plan,
    execution,
    state,
    adapter,
  });
  return {
    ...result,
    mode,
    target: plan.target,
    application: plan.application,
    sharedTokenRisk: plan.sharedTokenRisk,
    activation: plan.activation,
  };
}

async function runCli(argv) {
  const options = parseOnboardingArgs(argv);
  if (options.help) {
    process.stdout.write(`${onboardingUsage()}\n`);
    return;
  }
  const result = await runOnboarding({ options });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (['conflict', 'failed', 'verification_failed'].includes(result.status)) {
    process.exitCode = 1;
  }
}

runCliMain(import.meta.url, runCli);
