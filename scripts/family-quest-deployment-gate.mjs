#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const FAMILY_QUEST_APP = 'family-quest';
export const FAMILY_QUEST_MAX_PREVIEWS = 3;

export function evaluateDeploymentGate({
  app,
  authorized,
  authorizationResult,
}) {
  if (app !== FAMILY_QUEST_APP) {
    return {
      allowed: true,
      reason: 'Existing applications retain automatic deployment behavior.',
    };
  }
  if (authorizationResult !== 'success' || authorized !== 'true') {
    return {
      allowed: false,
      reason:
        'Family Quest deployment is fail-closed until explicitly authorized under #258.',
    };
  }
  return {
    allowed: true,
    reason: 'Family Quest deployment explicitly authorized.',
  };
}

export function evaluateCleanupGate({ app, authorized }) {
  if (app !== FAMILY_QUEST_APP) {
    return {
      allowed: true,
      reason:
        'Existing applications retain automatic preview cleanup behavior.',
    };
  }
  if (authorized !== 'true') {
    return {
      allowed: false,
      reason:
        'Family Quest cleanup is fail-closed until explicitly authorized under #258.',
    };
  }
  return {
    allowed: true,
    reason: 'Family Quest cleanup explicitly authorized.',
  };
}

export function evaluatePreviewCapacity({
  app,
  eventName,
  prNumber,
  environments,
  maxPreviews = FAMILY_QUEST_MAX_PREVIEWS,
}) {
  if (app !== FAMILY_QUEST_APP || eventName !== 'pull_request') {
    return {
      allowed: true,
      reason: 'Preview capacity only applies to Family Quest pull requests.',
    };
  }
  const previews = String(environments ?? '')
    .split(/\s+/)
    .filter(Boolean);
  const targetEnvironment = String(prNumber ?? '');
  if (!targetEnvironment) {
    return {
      allowed: false,
      reason: 'A pull request number is required to evaluate preview capacity.',
    };
  }
  if (previews.includes(targetEnvironment)) {
    return {
      allowed: true,
      reason: `Preview environment ${targetEnvironment} already exists and may be updated.`,
    };
  }
  if (previews.length >= maxPreviews) {
    return {
      allowed: false,
      reason: `Family Quest concurrent preview limit (${maxPreviews}) reached.`,
    };
  }
  return {
    allowed: true,
    reason: `Family Quest preview capacity available (${previews.length}/${maxPreviews}).`,
  };
}

export function evaluateDeploymentReadiness({
  app,
  affected,
  gateAllowed,
  resourceExists,
  capacityAllowed,
  eventName,
}) {
  if (affected !== 'Yes' || gateAllowed !== 'Yes') {
    return {
      ready: false,
      reason: 'Application is unaffected or the deployment gate is closed.',
    };
  }
  if (app !== FAMILY_QUEST_APP) {
    return {
      ready: true,
      reason: 'Existing application retains its deployment behavior.',
    };
  }
  if (resourceExists !== 'Yes') {
    return {
      ready: false,
      reason:
        'Family Quest SWA resource is missing; authorized provisioning under #258 is required before preview or deployment.',
    };
  }
  if (eventName !== 'push' && capacityAllowed !== 'Yes') {
    return {
      ready: false,
      reason:
        'Family Quest preview deployment skipped because capacity was not available or not evaluated.',
    };
  }
  return {
    ready: true,
    reason: 'Family Quest deployment gates and resource checks passed.',
  };
}

function parseArguments(argv) {
  const [mode, ...rest] = argv;
  if (!mode) {
    throw new Error('A mode is required.');
  }
  const options = { mode };
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (!flag?.startsWith('--') || value === undefined) {
      throw new Error(`Invalid or incomplete argument: ${flag ?? '(missing)'}`);
    }
    const key = flag
      .slice(2)
      .replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase());
    options[key] = value;
  }
  return options;
}

function yesNo(value) {
  return value ? 'Yes' : 'No';
}

function writeGithubOutput(outputPath, entries) {
  if (!outputPath || outputPath === '-') {
    return;
  }
  const content = Object.entries(entries)
    .map(([key, value]) => `${key}=${String(value).replace(/\r?\n/g, ' ')}\n`)
    .join('');
  appendFileSync(outputPath, content);
}

function runCli(argv) {
  const options = parseArguments(argv);
  let result;
  let entries;
  switch (options.mode) {
    case 'gate': {
      result = evaluateDeploymentGate({
        app: options.app,
        authorized: options.authorized,
        authorizationResult: options.authorizationResult,
      });
      entries = { allowed: yesNo(result.allowed), reason: result.reason };
      break;
    }
    case 'cleanup-gate': {
      result = evaluateCleanupGate({
        app: options.app,
        authorized: options.authorized,
      });
      entries = { allowed: yesNo(result.allowed), reason: result.reason };
      break;
    }
    case 'preview-capacity': {
      result = evaluatePreviewCapacity({
        app: options.app,
        eventName: options.event,
        prNumber: options.pr,
        environments: options.environments,
      });
      entries = { allowed: yesNo(result.allowed), reason: result.reason };
      break;
    }
    case 'readiness': {
      result = evaluateDeploymentReadiness({
        app: options.app,
        affected: options.affected,
        gateAllowed: options.gateAllowed,
        resourceExists: options.resourceExists,
        capacityAllowed: options.capacityAllowed,
        eventName: options.event,
      });
      entries = { ready: yesNo(result.ready), reason: result.reason };
      break;
    }
    default:
      throw new Error(`Unknown mode: ${options.mode}`);
  }
  writeGithubOutput(options.githubOutput, entries);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
