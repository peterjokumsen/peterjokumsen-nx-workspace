#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { parseFlags, runCliMain } from './ci/cli-args.mjs';

export const FAMILY_QUEST_APP = 'family-quest';
// Retained as documented Free-plan headroom; live previews remain disabled by
// default so this capacity check is never a credential authorization boundary.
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
  return {
    allowed: false,
    reason:
      authorized === 'true'
        ? 'Family Quest live previews are disabled; no authorized preview environments exist to clean up.'
        : 'Family Quest cleanup is fail-closed and live previews are disabled.',
  };
}

export function evaluatePreviewCapacity({ app }) {
  if (app !== FAMILY_QUEST_APP) {
    return {
      allowed: true,
      reason: 'Preview capacity only applies to Family Quest pull requests.',
    };
  }
  return {
    allowed: false,
    reason:
      'Family Quest live PR previews are disabled pending #258 authorization; no preview credentials or environments are created.',
  };
}

export function evaluateDeploymentReadiness({
  app,
  affected,
  gateAllowed,
  resourceExists,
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
  if (eventName !== 'push') {
    return {
      ready: false,
      reason:
        'Family Quest live PR previews are disabled pending #258 authorization.',
    };
  }
  if (resourceExists !== 'Yes') {
    return {
      ready: false,
      reason:
        'Family Quest SWA resource is missing; authorized provisioning under #258 is required before preview or deployment.',
    };
  }
  return {
    ready: true,
    reason: 'Family Quest deployment gates and resource checks passed.',
  };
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
  const [mode, ...rest] = argv;
  if (!mode) {
    throw new Error('A mode is required.');
  }
  const options = { ...parseFlags(rest), mode };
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

runCliMain(import.meta.url, runCli);
