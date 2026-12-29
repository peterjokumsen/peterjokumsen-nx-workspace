import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  evaluateGateResults,
  inspectExpectedCoverage,
  stageProjectE2eEvidence,
} from './e2e-evidence.mjs';

test('stages multiple opted-in projects with Playwright JSON, screenshots and traces', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'e2e-ev-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  for (const project of ['family-quest', 'synthetic-demo']) {
    const dir = join(root, 'dist', 'e2e-evidence', project);
    mkdirSync(join(dir, 'screenshots', project, 'mobile-chrome'), {
      recursive: true,
    });
    mkdirSync(join(dir, 'traces'), { recursive: true });
    writeFileSync(
      join(dir, 'playwright-results.json'),
      JSON.stringify({
        suites: [],
        stats: { expected: 2, unexpected: 0, skipped: 0 },
      }),
    );
    writeFileSync(
      join(dir, 'screenshots', project, 'mobile-chrome', 'home-light.png'),
      'png',
    );
    writeFileSync(
      join(dir, 'expected-coverage.json'),
      JSON.stringify({
        expected: [
          {
            platform: 'web',
            app: project,
            device: 'mobile-chrome',
            state: 'home-light',
            theme: 'light',
          },
        ],
      }),
    );
    writeFileSync(join(dir, 'traces', 'trace.zip'), 'zip');

    const summary = stageProjectE2eEvidence({
      workspaceRoot: root,
      project,
      sha: 'abc123',
      runId: '100',
      runAttempt: '1',
      e2eOutcome: 'success',
    });
    assert.equal(summary.project, project);
    assert.equal(summary.playwright.status, 'present');
    assert.equal(summary.playwright.passed, 2);
    assert.equal(summary.screenshotCount, 1);
    assert.equal(summary.traceCount, 1);
    assert.equal(summary.expectedCoverage.status, 'present');
    assert.equal(summary.expectedCoverage.scenarios, 1);
    assert.equal(summary.expectedCoveragePresent, true);
    assert.deepEqual(summary.screenshots, [
      `screenshots/${project}/mobile-chrome/home-light.png`,
    ]);
    assert.ok(existsSync(join(dir, 'evidence-summary.json')));
  }
});

test('reports absent and malformed expected coverage honestly', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'e2e-ev-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  assert.deepEqual(inspectExpectedCoverage(join(root, 'missing.json')), {
    status: 'absent',
    scenarios: 0,
  });
  const malformed = join(root, 'expected-coverage.json');
  writeFileSync(malformed, JSON.stringify({ expected: [{ app: '' }] }));
  assert.deepEqual(inspectExpectedCoverage(malformed), {
    status: 'malformed',
    scenarios: 0,
  });
  const valid = join(root, 'valid-coverage.json');
  writeFileSync(
    valid,
    JSON.stringify([
      {
        platform: 'web',
        app: 'synthetic-demo',
        device: 'desktop-chrome',
        state: 'home',
      },
    ]),
  );
  assert.deepEqual(inspectExpectedCoverage(valid), {
    status: 'present',
    scenarios: 1,
  });
  const symlink = join(root, 'link-coverage.json');
  symlinkSync(valid, symlink);
  assert.throws(() => inspectExpectedCoverage(symlink), /unsafe/i);
});

test('reports absent and malformed Playwright JSON honestly without masking failure outcome', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'e2e-ev-bad-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const absent = stageProjectE2eEvidence({
    workspaceRoot: root,
    project: 'opt-in-app',
    e2eOutcome: 'failure',
  });
  assert.equal(absent.playwright.status, 'absent');
  assert.equal(absent.e2eOutcome, 'failure');

  const malformedDir = join(root, 'dist', 'e2e-evidence', 'malformed-app');
  mkdirSync(malformedDir, { recursive: true });
  writeFileSync(join(malformedDir, 'playwright-results.json'), '{not-json');
  const malformed = stageProjectE2eEvidence({
    workspaceRoot: root,
    project: 'malformed-app',
    e2eOutcome: 'failure',
  });
  assert.equal(malformed.playwright.status, 'malformed');
  const written = JSON.parse(
    readFileSync(join(malformedDir, 'evidence-summary.json'), 'utf8'),
  );
  assert.equal(written.playwright.status, 'malformed');
});

test('rejects unsafe project names and symlinks in evidence directory', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'e2e-ev-sec-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  assert.throws(() =>
    stageProjectE2eEvidence({
      workspaceRoot: root,
      project: '../escape',
    }),
  );

  const dir = join(root, 'dist', 'e2e-evidence', 'unsafe-app');
  mkdirSync(dir, { recursive: true });
  symlinkSync('/etc/passwd', join(dir, 'leak.txt'));
  assert.throws(() =>
    stageProjectE2eEvidence({
      workspaceRoot: root,
      project: 'unsafe-app',
    }),
  );
});

test('gate aggregation preserves failures, cancellations and opt-out skips', () => {
  assert.equal(
    evaluateGateResults({
      unitResult: 'success',
      e2eResult: 'skipped',
      ciE2eProjects: [],
    }).passed,
    true,
  );
  assert.equal(
    evaluateGateResults({
      unitResult: 'success',
      e2eResult: 'skipped',
      ciE2eProjects: ['family-quest'],
    }).passed,
    false,
  );
  assert.equal(
    evaluateGateResults({
      unitResult: 'success',
      e2eResult: 'failure',
      ciE2eProjects: ['family-quest'],
    }).passed,
    false,
  );
  assert.equal(
    evaluateGateResults({
      unitResult: 'cancelled',
      e2eResult: 'success',
      ciE2eProjects: ['family-quest'],
    }).passed,
    false,
  );
  assert.equal(
    evaluateGateResults({
      unitResult: 'success',
      e2eResult: 'success',
      ciE2eProjects: ['family-quest'],
    }).passed,
    true,
  );
});
