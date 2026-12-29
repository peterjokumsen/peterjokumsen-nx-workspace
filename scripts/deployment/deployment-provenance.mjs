#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseModeArgs, runCliMain } from '../ci/cli-args.mjs';
import { isRecord } from '../ci/validation.mjs';

export const PROVENANCE_SCHEMA_VERSION = 1;
const SHA_PATTERN = /^[0-9a-f]{40}$/i;
export const PROVENANCE_PHASES = Object.freeze({
  PREPARED: 'prepared',
  MUTATING: 'mutating',
  COMPLETED: 'completed',
  FAILED: 'failed',
});
export const PROVENANCE_OUTCOMES = Object.freeze({
  PENDING: 'pending',
  SUCCESS: 'success',
  FAILED: 'failed',
});

function requireValue(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

export function createDeploymentProvenance({
  app,
  pullRequestNumber,
  headSha,
  artifactSha,
  runId,
  target,
}) {
  requireValue(
    typeof app === 'string' && app.length > 0,
    'Provenance requires app.',
  );
  requireValue(
    Number.isInteger(Number(pullRequestNumber)) &&
      Number(pullRequestNumber) > 0,
    'Provenance requires a positive pull request number.',
  );
  requireValue(
    typeof headSha === 'string' && SHA_PATTERN.test(headSha),
    'Provenance requires headSha.',
  );
  requireValue(
    typeof artifactSha === 'string' && SHA_PATTERN.test(artifactSha),
    'Provenance requires artifactSha.',
  );
  requireValue(
    runId !== undefined && runId !== '',
    'Provenance requires runId.',
  );
  requireValue(
    isRecord(target) &&
      typeof target.swaName === 'string' &&
      target.swaName.length > 0 &&
      typeof target.resourceGroup === 'string' &&
      target.resourceGroup.length > 0,
    'Provenance requires target swaName and resourceGroup.',
  );
  return {
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    app,
    pullRequestNumber: Number(pullRequestNumber),
    headSha: headSha.toLowerCase(),
    artifactSha: artifactSha.toLowerCase(),
    runId: String(runId),
    target: {
      swaName: target.swaName,
      resourceGroup: target.resourceGroup,
    },
    mutationAttempted: false,
    phase: PROVENANCE_PHASES.PREPARED,
    outcome: PROVENANCE_OUTCOMES.PENDING,
  };
}

export function updateDeploymentProvenance(provenance, phase) {
  if (!isRecord(provenance)) {
    throw new Error('Cannot update missing deployment provenance.');
  }
  switch (phase) {
    case PROVENANCE_PHASES.MUTATING:
      return {
        ...provenance,
        mutationAttempted: true,
        phase,
        outcome: PROVENANCE_OUTCOMES.PENDING,
      };
    case PROVENANCE_PHASES.COMPLETED:
      return {
        ...provenance,
        mutationAttempted: true,
        phase,
        outcome: PROVENANCE_OUTCOMES.SUCCESS,
      };
    case PROVENANCE_PHASES.FAILED:
      return {
        ...provenance,
        phase,
        outcome: PROVENANCE_OUTCOMES.FAILED,
      };
    default:
      throw new Error(`Unsupported provenance phase: '${String(phase)}'.`);
  }
}

export function validateDeploymentProvenance(value) {
  if (!isRecord(value)) {
    return {
      status: 'invalid',
      reason: 'Deployment provenance must be an object.',
    };
  }
  if (value.schemaVersion !== PROVENANCE_SCHEMA_VERSION) {
    return {
      status: 'invalid',
      reason: 'Unsupported deployment provenance schema.',
    };
  }
  if (
    typeof value.app !== 'string' ||
    value.app.length === 0 ||
    !Number.isInteger(value.pullRequestNumber) ||
    value.pullRequestNumber <= 0 ||
    typeof value.headSha !== 'string' ||
    !SHA_PATTERN.test(value.headSha) ||
    typeof value.artifactSha !== 'string' ||
    !SHA_PATTERN.test(value.artifactSha) ||
    typeof value.runId !== 'string' ||
    value.runId.length === 0 ||
    !isRecord(value.target) ||
    typeof value.target.swaName !== 'string' ||
    typeof value.target.resourceGroup !== 'string' ||
    typeof value.mutationAttempted !== 'boolean' ||
    !Object.values(PROVENANCE_PHASES).includes(value.phase) ||
    !Object.values(PROVENANCE_OUTCOMES).includes(value.outcome)
  ) {
    return { status: 'invalid', reason: 'Deployment provenance is malformed.' };
  }
  return { status: 'valid', provenance: value };
}

export function readDeploymentProvenance(path) {
  if (!path || !existsSync(path)) {
    return { status: 'missing' };
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return validateDeploymentProvenance(parsed);
  } catch (error) {
    return {
      status: 'invalid',
      reason: `Deployment provenance is unreadable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function write(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function runCli(argv) {
  const { mode, options } = parseModeArgs(argv);
  if (!options.path) {
    throw new Error('A provenance file path is required.');
  }
  if (mode === 'init') {
    write(
      options.path,
      createDeploymentProvenance({
        app: options.app,
        pullRequestNumber: options.prNumber,
        headSha: options.headSha,
        artifactSha: options.sha,
        runId: options.runId,
        target: {
          swaName: options.swaName,
          resourceGroup: options.resourceGroup,
        },
      }),
    );
    return;
  }
  const current = readDeploymentProvenance(options.path);
  if (current.status !== 'valid') {
    throw new Error(current.reason ?? 'Deployment provenance is missing.');
  }
  if (
    ![
      PROVENANCE_PHASES.MUTATING,
      PROVENANCE_PHASES.COMPLETED,
      PROVENANCE_PHASES.FAILED,
    ].includes(mode)
  ) {
    throw new Error(`Unknown provenance mode: ${String(mode)}`);
  }
  write(options.path, updateDeploymentProvenance(current.provenance, mode));
}

runCliMain(import.meta.url, runCli);
