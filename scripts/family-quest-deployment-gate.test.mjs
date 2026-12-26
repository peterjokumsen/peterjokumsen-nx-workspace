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

test('cleanup gate preserves existing apps and blocks Family Quest cleanup', () => {
  assert.equal(
    evaluateCleanupGate({ app: 'bb-score', authorized: '' }).allowed,
    true,
  );
  assert.equal(
    evaluateCleanupGate({ app: 'family-quest', authorized: '' }).allowed,
    false,
  );
  assert.equal(
    evaluateCleanupGate({ app: 'family-quest', authorized: 'false' }).allowed,
    false,
  );
  assert.equal(
    evaluateCleanupGate({ app: 'family-quest', authorized: 'true' }).allowed,
    false,
  );
});

test('Family Quest live previews are disabled fail-closed even under capacity', () => {
  for (const scenario of [
    'blog|pull_request|1|2 3 4',
    'family-quest|push||',
    'family-quest|pull_request||',
    'family-quest|pull_request|10|10 11',
    'family-quest|pull_request|14|10 11 12',
  ]) {
    const [app, eventName, prNumber, environments] = scenario.split('|');
    assert.equal(
      evaluatePreviewCapacity({
        app,
        eventName,
        prNumber,
        environments,
      }).allowed,
      app !== 'family-quest',
    );
  }
});

test('deployment readiness models missing resources, closed gates and disabled previews', () => {
  const scenarios = [
    'blog|No|Yes||pull_request|false',
    'blog|Yes|No||pull_request|false',
    'blog|Yes|Yes||pull_request|true',
    'family-quest|No|Yes|Yes|push|false',
    'family-quest|Yes|No|Yes|push|false',
    'family-quest|Yes|Yes|No|push|false',
    'family-quest|Yes|Yes|Yes|pull_request|false',
    'family-quest|Yes|Yes|Yes|push|true',
  ];
  for (const scenario of scenarios) {
    const [app, affected, gateAllowed, resourceExists, eventName, expected] =
      scenario.split('|');
    assert.equal(
      evaluateDeploymentReadiness({
        app,
        affected,
        gateAllowed,
        resourceExists,
        capacityAllowed: 'No',
        eventName,
      }).ready,
      expected === 'true',
    );
  }
});

function runCli(args) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
  });
}

function assertSuccessfulJson(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function withTempOutput(operation) {
  const tempDir = mkdtempSync(join(tmpdir(), 'fq-gate-'));
  try {
    return operation(join(tempDir, 'github-output.txt'));
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function assertCliFails(args, pattern) {
  const result = runCli(args);
  assert.equal(result.status, 1);
  if (pattern) {
    assert.match(result.stderr, pattern);
  }
}

test('CLI writes GitHub outputs and fails closed on invalid arguments', () => {
  withTempOutput((outputPath) => {
    const gateResult = assertSuccessfulJson(
      runCli([
        'gate',
        '--app',
        'family-quest',
        '--authorized',
        '',
        '--authorization-result',
        'skipped',
        '--github-output',
        outputPath,
      ]),
    );
    assert.equal(gateResult.allowed, false);
    assert.match(readFileSync(outputPath, 'utf8'), /allowed=No/);

    const cleanupResult = assertSuccessfulJson(
      runCli([
        'cleanup-gate',
        '--app',
        'blog',
        '--authorized',
        '',
        '--github-output',
        '-',
      ]),
    );
    assert.equal(cleanupResult.allowed, true);

    const capacityResult = assertSuccessfulJson(
      runCli([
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
      ]),
    );
    assert.equal(capacityResult.allowed, false);

    const readinessResult = assertSuccessfulJson(
      runCli([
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
      ]),
    );
    assert.equal(readinessResult.ready, false);

    assertCliFails(['unknown']);
  });
});

test('CLI reports missing arguments without crashing', () => {
  assertCliFails([], /mode is required/i);
  assertCliFails(['gate', '--app'], /invalid or incomplete argument/i);
  assertCliFails(['']);
});

test('gate written output values stay single-line', () => {
  withTempOutput((outputPath) => {
    writeFileSync(outputPath, '');
    const result = runCli([
      'gate',
      '--app',
      'blog',
      '--authorized',
      '',
      '--authorization-result',
      'skipped',
      '--github-output',
      outputPath,
    ]);
    assertSuccessfulJson(result);
    const output = readFileSync(outputPath, 'utf8');
    assert.match(output, /allowed=Yes/);
    assert.equal(output.split('\n').filter(Boolean).length, 2);
  });
});
