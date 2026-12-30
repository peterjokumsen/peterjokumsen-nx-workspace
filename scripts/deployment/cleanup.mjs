import { appendFileSync } from 'node:fs';
import { parseFlags, runCliMain } from '../ci/cli-args.mjs';
import {
  canonicalPullRequestNumber,
  getApplication,
  getSwaResource,
  loadDeploymentConfig,
} from './config.mjs';

export function buildPreviewCleanupPlan({ app, prNumber }) {
  if (!app.enabled) {
    return {
      skip: true,
      action: 'none',
      reason: `Application '${app.name}' is disabled.`,
    };
  }
  if (!app.cleanup.enabled) {
    return {
      skip: true,
      action: 'none',
      reason: `Preview cleanup is disabled for '${app.name}'.`,
    };
  }
  const number = canonicalPullRequestNumber(prNumber);
  const resource = getSwaResource(app, 'cleanup');
  return {
    skip: false,
    action: 'check',
    app: app.name,
    swaName: resource.swaName,
    resourceGroup: resource.resourceGroup,
    environmentName: String(number),
  };
}

export function evaluateCleanupPlan({ plan, environmentCount }) {
  if (plan.skip) {
    return { delete: false, reason: plan.reason };
  }
  const count = Number(environmentCount);
  if (!Number.isInteger(count) || count < 0) {
    throw new Error('Environment count must be a non-negative integer.');
  }
  return {
    delete: count > 0,
    reason:
      count > 0
        ? `Preview environment '${plan.environmentName}' exists for '${plan.app}'.`
        : `No preview environment '${plan.environmentName}' found for '${plan.app}'; nothing to close.`,
  };
}

function runCli(argv) {
  const options = parseFlags(argv);
  const config = loadDeploymentConfig(options.workspaceRoot ?? process.cwd());
  const app = getApplication(config, options.app);
  const plan = buildPreviewCleanupPlan({ app, prNumber: options.pr });
  const result = evaluateCleanupPlan({
    plan,
    environmentCount: options.environmentCount ?? 0,
  });
  const outputs = plan.skip
    ? { skip: 'Yes', delete: 'No', reason: result.reason }
    : {
        skip: 'No',
        delete: result.delete ? 'Yes' : 'No',
        swa_name: plan.swaName,
        resource_group: plan.resourceGroup,
        environment_name: plan.environmentName,
        reason: result.reason,
      };
  if (options.githubOutput) {
    appendFileSync(
      options.githubOutput,
      Object.entries(outputs)
        .map(
          ([key, value]) => `${key}=${String(value).replace(/\r?\n/g, ' ')}\n`,
        )
        .join(''),
    );
  }
  process.stdout.write(`${JSON.stringify({ ...plan, ...result })}\n`);
}

runCliMain(import.meta.url, runCli);
