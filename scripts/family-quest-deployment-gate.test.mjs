import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  evaluateCleanupGate,
  evaluateDeploymentGate,
  evaluateDeploymentReadiness,
  evaluatePreviewCapacity,
} from './family-quest-deployment-gate.mjs';

const scriptPath = fileURLToPath(
  new URL('./family-quest-deployment-gate.mjs', import.meta.url),
);

test('deployment gate keeps existing apps automatic and Family Quest fail-closed', () => {
  assert.equal(
    evaluateDeploymentGate({
      app: 'blog',
      authorized: '',
      authorizationResult: 'skipped',
    }).allowed,
    true,
  );

  for (const scenario of [
    { authorized: '', authorizationResult: 'skipped' },
    { authorized: 'false', authorizationResult: 'success' },
    { authorized: '', authorizationResult: 'success' },
    { authorized: 'true', authorizationResult: 'failure' },
  ]) {
    assert.equal(
      evaluateDeploymentGate({ app: 'family-quest', ...scenario }).allowed,
      false,
    );
  }

  assert.equal(
    evaluateDeploymentGate({
      app: 'family-quest',
      authorized: 'true',
      authorizationResult: 'success',
    }).allowed,
    true,
  );
});

test('cleanup gate preserves existing apps and blocks unauthorized Family Quest cleanup', () => {
  assert.equal(
    evaluateCleanupGate({ app: 'bb-score', authorized: '' }).allowed,
    true,
  );
  assert.equal(
    evaluateCleanupGate({ app: 'family-quest', authorized: '' }).allowed,
    false,
  );
  assert.equal(
    evaluateCleanupGate({ app: 'family-quest', authorized: 'true' }).allowed,
    true,
  );
});

test('preview capacity allows updates and caps concurrent Family Quest previews at three', () => {
  assert.equal(
    evaluatePreviewCapacity({
      app: 'blog',
      eventName: 'pull_request',
      prNumber: '1',
      environments: '2\n3\n4',
    }).allowed,
    true,
  );
  assert.equal(
    evaluatePreviewCapacity({
      app: 'family-quest',
      eventName: 'push',
      prNumber: '',
      environments: '2\n3\n4',
    }).allowed,
    true,
  );
  assert.equal(
    evaluatePreviewCapacity({
      app: 'family-quest',
      eventName: 'pull_request',
      prNumber: '',
      environments: '',
    }).allowed,
    false,
  );
  assert.equal(
    evaluatePreviewCapacity({
      app: 'family-quest',
      eventName: 'pull_request',
      prNumber: '10',
      environments: '11\n12',
    }).allowed,
    true,
  );
  assert.equal(
    evaluatePreviewCapacity({
      app: 'family-quest',
      eventName: 'pull_request',
      prNumber: '10',
      environments: '10\n11\n12\n13',
    }).allowed,
    true,
  );
  assert.equal(
    evaluatePreviewCapacity({
      app: 'family-quest',
      eventName: 'pull_request',
      prNumber: '14',
      environments: '10\n11\n12',
    }).allowed,
    false,
  );
});

test('deployment readiness models missing resources and unapproved gates', () => {
  assert.equal(
    evaluateDeploymentReadiness({
      app: 'blog',
      affected: 'No',
      gateAllowed: 'Yes',
      resourceExists: '',
      capacityAllowed: '',
      eventName: 'pull_request',
    }).ready,
    false,
  );
  assert.equal(
    evaluateDeploymentReadiness({
      app: 'blog',
      affected: 'Yes',
      gateAllowed: 'No',
      resourceExists: '',
      capacityAllowed: '',
      eventName: 'pull_request',
    }).ready,
    false,
  );
  assert.equal(
    evaluateDeploymentReadiness({
      app: 'blog',
      affected: 'Yes',
      gateAllowed: 'Yes',
      resourceExists: '',
      capacityAllowed: '',
      eventName: 'pull_request',
    }).ready,
    true,
  );
  assert.equal(
    evaluateDeploymentReadiness({
      app: 'family-quest',
      affected: 'Yes',
      gateAllowed: 'Yes',
      resourceExists: 'No',
      capacityAllowed: '',
      eventName: 'push',
    }).ready,
    false,
  );
  assert.equal(
    evaluateDeploymentReadiness({
      app: 'family-quest',
      affected: 'Yes',
      gateAllowed: 'Yes',
      resourceExists: 'Yes',
      capacityAllowed: 'No',
      eventName: 'pull_request',
    }).ready,
    false,
  );
  assert.equal(
    evaluateDeploymentReadiness({
      app: 'family-quest',
      affected: 'Yes',
      gateAllowed: 'Yes',
      resourceExists: 'Yes',
      capacityAllowed: '',
      eventName: 'push',
    }).ready,
    true,
  );
  assert.equal(
    evaluateDeploymentReadiness({
      app: 'family-quest',
      affected: 'Yes',
      gateAllowed: 'Yes',
      resourceExists: 'Yes',
      capacityAllowed: 'Yes',
      eventName: 'pull_request',
    }).ready,
    true,
  );
});

test('CLI writes GitHub outputs and fails closed on invalid arguments', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'fq-gate-'));
  try {
    const outputPath = join(tempDir, 'github-output.txt');
    const result = spawnSync(
      process.execPath,
      [
        scriptPath,
        'gate',
        '--app',
        'family-quest',
        '--authorized',
        '',
        '--authorization-result',
        'skipped',
        '--github-output',
        outputPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).allowed, false);
    assert.match(readFileSync(outputPath, 'utf8'), /allowed=No/);

    const cleanupResult = spawnSync(
      process.execPath,
      [
        scriptPath,
        'cleanup-gate',
        '--app',
        'blog',
        '--authorized',
        '',
        '--github-output',
        '-',
      ],
      { encoding: 'utf8' },
    );
    assert.equal(cleanupResult.status, 0, cleanupResult.stderr);
    assert.equal(JSON.parse(cleanupResult.stdout).allowed, true);

    const capacityResult = spawnSync(
      process.execPath,
      [
        scriptPath,
        'preview-capacity',
        '--app',
        'family-quest',
        '--event',
        'pull_request',
        '--pr',
        '4',
        '--environments',
        '1\n2\n3',
        '--github-output',
        outputPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(capacityResult.status, 0, capacityResult.stderr);
    assert.equal(JSON.parse(capacityResult.stdout).allowed, false);

    const readinessResult = spawnSync(
      process.execPath,
      [
        scriptPath,
        'readiness',
        '--app',
        'family-quest',
        '--affected',
        'Yes',
        '--gate-allowed',
        'Yes',
        '--resource-exists',
        'No',
        '--capacity-allowed',
        '',
        '--event',
        'push',
        '--github-output',
        outputPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(readinessResult.status, 0, readinessResult.stderr);
    assert.equal(JSON.parse(readinessResult.stdout).ready, false);

    const invalidResult = spawnSync(process.execPath, [scriptPath, 'unknown'], {
      encoding: 'utf8',
    });
    assert.equal(invalidResult.status, 1);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('CLI reports missing arguments without crashing', () => {
  const result = spawnSync(process.execPath, [scriptPath], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /mode is required/i);

  const invalidFlag = spawnSync(
    process.execPath,
    [scriptPath, 'gate', '--app'],
    { encoding: 'utf8' },
  );
  assert.equal(invalidFlag.status, 1);
  assert.match(invalidFlag.stderr, /invalid or incomplete argument/i);

  const missingModeValue = spawnSync(process.execPath, [scriptPath, ''], {
    encoding: 'utf8',
  });
  assert.equal(missingModeValue.status, 1);
});

test('gate written output values stay single-line', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'fq-gate-'));
  try {
    const outputPath = join(tempDir, 'output.txt');
    writeFileSync(outputPath, '');
    const result = spawnSync(
      process.execPath,
      [
        scriptPath,
        'gate',
        '--app',
        'blog',
        '--authorized',
        '',
        '--authorization-result',
        'skipped',
        '--github-output',
        outputPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    const output = readFileSync(outputPath, 'utf8');
    assert.match(output, /allowed=Yes/);
    assert.equal(output.split('\n').filter(Boolean).length, 2);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
