#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { parseModeArgs, runCliMain } from '../ci/cli-args.mjs';
import { formatGithubOutput } from '../ci/github-output.mjs';
import { buildPreviewCleanupPlan } from './cleanup.mjs';
import {
  getApplication,
  getSwaResource,
  loadDeploymentConfig,
} from './config.mjs';

const AUTH_OR_PROVIDER_PATTERN =
  /AuthorizationFailed|AuthenticationFailed|Unauthorized|InvalidAuthenticationToken|ExpiredAuthenticationToken|Forbidden|login failed|Please run 'az login'|No subscription|SubscriptionNotFound|InvalidSubscriptionId|MissingSubscription|ServiceUnavailable|InternalServerError|TooManyRequests|RequestDisallowedByPolicy/i;
const MISSING_RESOURCE_PATTERN =
  /\b(?:ResourceNotFound|ResourceGroupNotFound|StaticWebAppNotFound|NotFound)\b/i;

export function classifyAzureFailure({ status = 1, stderr = '', stdout = '' }) {
  if (status === 0) {
    return null;
  }
  const text = `${stderr}\n${stdout}`;
  if (AUTH_OR_PROVIDER_PATTERN.test(text)) {
    return 'provider';
  }
  if (MISSING_RESOURCE_PATTERN.test(text)) {
    return 'missing';
  }
  return 'provider';
}

function defaultRunAz(args) {
  const result = spawnSync('az', [...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: '/opt/az/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      AZURE_CORE_ONLY_SHOW_ERRORS: 'true',
    },
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? result.error?.message ?? '',
  };
}

function azErrorMessage(result) {
  const detail = String(result.stderr || result.stdout || '')
    .trim()
    .split(/\r?\n/)
    .findLast(Boolean);
  return detail || `az exited with status ${result.status}`;
}

function parseEnvironmentCount(stdout) {
  const trimmed = String(stdout ?? '').trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Azure CLI returned an invalid preview environment count: '${trimmed}'.`,
    );
  }
  return Number(trimmed);
}

function environmentListArgs(plan) {
  return [
    'staticwebapp',
    'environment',
    'list',
    '--name',
    plan.swaName,
    '--resource-group',
    plan.resourceGroup,
    '--query',
    `[?name=='${plan.environmentName}'] | length(@)`,
    '--output',
    'tsv',
  ];
}

function environmentDeleteArgs(plan) {
  return [
    'rest',
    '--method',
    'delete',
    '--url',
    `/subscriptions/{subscriptionId}/resourceGroups/${plan.resourceGroup}/providers/Microsoft.Web/staticSites/${plan.swaName}/builds/${plan.environmentName}?api-version=2024-04-01`,
    '--only-show-errors',
  ];
}

function missingResourceResult(plan, phase) {
  const resource = plan.resourceGroup
    ? `resource group '${plan.resourceGroup}' or static web app '${plan.swaName}'`
    : `static web app '${plan.swaName}'`;
  return {
    status: 'absent',
    deleted: false,
    reason: `Azure ${resource} was not found while ${phase} for '${plan.app}'; verified missing resource is idempotent cleanup success.`,
  };
}

function providerFailure(plan, phase, result) {
  return new Error(
    `Azure preview cleanup failed while ${phase} for '${plan.app}': ${azErrorMessage(result)}`,
  );
}

export function executePreviewCleanup({
  config,
  appName,
  prNumber,
  runAz = defaultRunAz,
}) {
  const app = getApplication(config, appName);
  const plan = buildPreviewCleanupPlan({ app, prNumber });
  if (plan.skip) {
    return { status: 'skipped', deleted: false, reason: plan.reason };
  }
  const expected = getSwaResource(app, 'cleanup');
  if (
    !/^[1-9]\d*$/.test(plan.environmentName) ||
    plan.environmentName === 'production' ||
    plan.swaName !== expected.swaName ||
    plan.resourceGroup !== expected.resourceGroup
  ) {
    throw new Error(
      `Refusing cleanup for '${app.name}': target must be the exact pull request preview on '${expected.swaName}' / '${expected.resourceGroup}'.`,
    );
  }
  const list = runAz(environmentListArgs(plan));
  if (list.status !== 0) {
    if (classifyAzureFailure(list) === 'missing') {
      return missingResourceResult(plan, 'listing preview environments');
    }
    throw providerFailure(plan, 'listing preview environments', list);
  }
  const count = parseEnvironmentCount(list.stdout);
  if (count === 0) {
    return {
      status: 'absent',
      deleted: false,
      reason: `No preview environment '${plan.environmentName}' exists for '${plan.app}'; verified missing preview is idempotent cleanup success.`,
    };
  }
  const deletion = runAz(environmentDeleteArgs(plan));
  if (deletion.status !== 0) {
    if (classifyAzureFailure(deletion) === 'missing') {
      return missingResourceResult(plan, 'closing the preview environment');
    }
    throw providerFailure(plan, 'closing the preview environment', deletion);
  }
  return {
    status: 'deleted',
    deleted: true,
    reason: `Closed preview environment '${plan.environmentName}' for '${plan.app}'.`,
  };
}

export function planPreviewCleanup({ config, appName, prNumber }) {
  const app = getApplication(config, appName);
  return buildPreviewCleanupPlan({ app, prNumber });
}

function planOutputs(plan) {
  if (plan.skip) {
    return { skip: 'Yes', delete: 'No', reason: plan.reason };
  }
  return {
    skip: 'No',
    delete: 'No',
    swa_name: plan.swaName,
    resource_group: plan.resourceGroup,
    environment_name: plan.environmentName,
    reason: `Preview environment '${plan.environmentName}' cleanup planned for '${plan.app}'.`,
  };
}

function executionOutputs(result) {
  return {
    status: result.status,
    deleted: result.deleted ? 'Yes' : 'No',
    reason: result.reason,
  };
}

function appendSummary(result) {
  if (!process.env.GITHUB_STEP_SUMMARY) {
    return;
  }
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### Preview cleanup\n\n- Status: ${result.status}\n- Deleted: ${result.deleted ? 'yes' : 'no'}\n- ${result.reason}\n`,
  );
}

function writeCliOutputs(options, outputs) {
  if (options.githubOutput) {
    appendFileSync(options.githubOutput, formatGithubOutput(outputs));
  }
}

function runCli(argv) {
  const { mode, options } = parseModeArgs(argv);
  const config = loadDeploymentConfig(options.workspaceRoot ?? process.cwd());
  if (mode === 'plan') {
    const plan = planPreviewCleanup({
      config,
      appName: options.app,
      prNumber: options.pr,
    });
    const outputs = planOutputs(plan);
    writeCliOutputs(options, outputs);
    process.stdout.write(`${JSON.stringify({ plan, ...outputs })}\n`);
    return;
  }
  if (mode === 'execute') {
    const result = executePreviewCleanup({
      config,
      appName: options.app,
      prNumber: options.pr,
    });
    writeCliOutputs(options, executionOutputs(result));
    appendSummary(result);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  throw new Error(`Unknown cleanup mode: ${mode ?? '(missing)'}`);
}

runCliMain(import.meta.url, runCli);
