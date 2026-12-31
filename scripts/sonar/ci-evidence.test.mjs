import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  cleanupTempDir,
  createCaptureStream,
  createGitRunner,
  makeTempDir,
} from '../ci/test-helpers.mjs';
import { SonarApiError } from './ci-api.mjs';
import {
  ExitBlocked,
  ExitGateFailed,
  ExitSuccess,
  StatusBlocked,
  StatusGateFailed,
  StatusInvalid,
  StatusPassed,
  StatusUnavailable,
  loadCiConfig,
} from './ci-contract.mjs';
import {
  CI_EVIDENCE_CONTRACT,
  collectCiEvidence,
  runCiCli,
  verifyCiGitProvenance,
} from './ci-evidence.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const config = loadCiConfig(workspaceRoot);
const repository = 'peterjokumsen/peterjokumsen-nx-workspace';
const headSha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);

function findingIssue(key = 'issue-1', overrides = {}) {
  return {
    key,
    rule: 'ts:S1',
    type: 'CODE_SMELL',
    severity: 'MAJOR',
    component: `${config.projectKey}:src/a.ts`,
    project: config.projectKey,
    line: 3,
    message: 'Fix issue',
    ...overrides,
  };
}

function coverageSummary() {
  return {
    schemaVersion: 1,
    scope: 'full',
    reports: [
      {
        language: 'javascript',
        path: 'coverage/sonar/lcov.info',
        status: 'available',
        bytes: 100,
        sha256: 'c'.repeat(64),
      },
    ],
  };
}

function createMetadataFile(root) {
  const path = join(root, 'sonar-report-task.txt');
  writeFileSync(
    path,
    [
      `projectKey=${config.projectKey}`,
      'serverUrl=https://sonarcloud.io',
      'ceTaskId=AY1234567890',
      'ceTaskUrl=https://sonarcloud.io/api/ce/task?id=AY1234567890',
      '',
    ].join('\n'),
  );
  return path;
}

function createScenario() {
  const root = makeTempDir('sonar-ci-evidence-');
  const metadataPath = createMetadataFile(root);
  const state = {
    task: {
      id: 'AY1234567890',
      status: 'SUCCESS',
      analysisId: 'analysis-1',
      componentKey: config.projectKey,
      type: 'REPORT',
      errorMessage: '',
      pullRequest: '',
      branch: 'main',
      branchType: 'BRANCH',
      scannerContext: `Project scanner properties:\n - sonar.scm.revision=${headSha}\n - sonar.branch.name=main\n`,
    },
    taskError: null,
    taskCalls: 0,
    latest: { key: 'analysis-1', revision: headSha },
    latestSequence: null,
    latestCalls: 0,
    latestError: null,
    pr: {
      key: '42',
      commitSha: headSha,
      gateStatus: 'OK',
      target: 'main',
    },
    prSequence: null,
    prCalls: 0,
    prError: null,
    branchAnalysisCalls: 0,
    gate: { rawStatus: 'OK', conditions: [] },
    gateError: null,
    issues: [],
    issuesTarget: null,
    issuesError: null,
    calls: [],
  };
  const api = {
    async getTask(taskId) {
      state.calls.push('task');
      state.taskCalls += 1;
      if (state.taskError) throw state.taskError;
      return { ...state.task, id: state.task.id || taskId };
    },
    async getLatestBranchAnalysis() {
      state.calls.push('latest-branch-analysis');
      state.latestCalls += 1;
      if (state.latestError) throw state.latestError;
      if (state.latestSequence) {
        return state.latestSequence[
          Math.min(state.latestCalls - 1, state.latestSequence.length - 1)
        ];
      }
      return state.latest;
    },
    async searchAnalyses() {
      state.branchAnalysisCalls += 1;
      throw new Error('PR attribution must not use branch analyses');
    },
    async getPullRequest() {
      state.calls.push('pull-request');
      state.prCalls += 1;
      if (state.prError) throw state.prError;
      if (state.prSequence) {
        return state.prSequence[
          Math.min(state.prCalls - 1, state.prSequence.length - 1)
        ];
      }
      return state.pr;
    },
    async getGate() {
      state.calls.push('gate');
      if (state.gateError) throw state.gateError;
      return state.gate;
    },
    async searchIssues(target) {
      state.calls.push('issues');
      state.issuesTarget = target;
      if (state.issuesError) throw state.issuesError;
      return state.issues;
    },
  };
  const options = (overrides = {}) => ({
    repoRoot: root,
    config,
    metadataPath,
    event: 'push',
    repository,
    headSha,
    baseSha,
    baseRef: 'main',
    headRef: 'main',
    headRepo: repository,
    ref: 'refs/heads/main',
    runId: '123',
    runAttempt: '1',
    prNumber: '',
    token: 'ci-ephemeral-token',
    coverageSummary: coverageSummary(),
    verifyGit: async () => ({}),
    api,
    now: () => new Date('2026-12-30T12:00:00.000Z'),
    sleep: async () => {},
    timeoutMs: 1000,
    pollIntervalMs: 1,
    maxAttempts: 3,
    ...overrides,
  });
  return { root, state, options };
}

async function withScenario(run) {
  const scenario = createScenario();
  try {
    return await run(scenario);
  } finally {
    cleanupTempDir(scenario.root);
  }
}

test('collects exact task, branch analysis, gate and findings evidence for trusted main pushes', () =>
  withScenario(async ({ state, options }) => {
    const evidence = await collectCiEvidence(options());
    assert.equal(evidence.contract, CI_EVIDENCE_CONTRACT);
    assert.equal(evidence.schemaVersion, 1);
    assert.equal(evidence.status, StatusPassed);
    assert.equal(evidence.exitCode, ExitSuccess);
    assert.equal(evidence.generatedAt, '2026-12-30T12:00:00.000Z');
    assert.equal(evidence.event, 'push');
    assert.equal(evidence.provenance.headSha, headSha);
    assert.equal(evidence.provenance.baseSha, baseSha);
    assert.equal(evidence.provenance.baseRef, 'main');
    assert.equal(evidence.provenance.prNumber, null);
    assert.deepEqual(evidence.task, {
      id: 'AY1234567890',
      status: 'SUCCESS',
      analysisId: 'analysis-1',
      revision: headSha,
    });
    assert.deepEqual(evidence.analysis, {
      id: 'analysis-1',
      revision: headSha,
    });
    assert.equal(evidence.gate.status, 'passed');
    assert.equal(evidence.findingsStatus, 'available');
    assert.equal(evidence.scope.coverage, 'full');
    assert.deepEqual(state.issuesTarget, { branch: 'main' });
    assert.equal(state.calls.filter((call) => call === 'gate').length, 1);
    assert.equal(state.branchAnalysisCalls, 0);
    assert.doesNotMatch(JSON.stringify(evidence), /ci-ephemeral-token/);
  }));

test('uses supported PR task, scanner revision and PR list evidence without branch attribution', () =>
  withScenario(async ({ state, options }) => {
    state.task = {
      ...state.task,
      pullRequest: '42',
      branch: 'feat/context',
      branchType: 'PULL_REQUEST',
      scannerContext:
        'Project scanner properties:\n' +
        ` - sonar.scm.revision=${headSha}\n` +
        ' - sonar.pullrequest.key=42\n' +
        ' - sonar.pullrequest.base=main\n',
    };
    const evidence = await collectCiEvidence(
      options({
        event: 'pull_request',
        headRef: 'feat/context',
        ref: 'refs/pull/42/merge',
        prNumber: '42',
      }),
    );
    assert.equal(evidence.status, StatusPassed);
    assert.equal(evidence.provenance.prNumber, 42);
    assert.equal(evidence.task.analysisId, 'analysis-1');
    assert.deepEqual(state.issuesTarget, { pullRequest: 42 });
    assert.equal(state.branchAnalysisCalls, 0);
    assert.equal(state.calls.includes('latest-branch-analysis'), false);
  }));

test('explicitly defers stacked PR bases and forks without faking targets', () =>
  withScenario(async ({ state, options }) => {
    const stacked = await collectCiEvidence(
      options({
        event: 'pull_request',
        baseRef: 'feat/367-sonar-local',
        headRef: 'feat/367-sonar-ci-migration',
        ref: 'refs/pull/42/merge',
        prNumber: '42',
      }),
    );
    assert.equal(stacked.status, StatusBlocked);
    assert.equal(stacked.exitCode, ExitBlocked);
    assert.equal(stacked.diagnostics[0].code, 'stack-base-unsupported');
    assert.equal(state.calls.length, 0);
    assert.equal(stacked.provenance.baseRef, 'feat/367-sonar-local');

    const fork = await collectCiEvidence(
      options({
        event: 'pull_request',
        headRef: 'feat/context',
        headRepo: 'someone/fork',
        ref: 'refs/pull/42/merge',
        prNumber: '42',
      }),
    );
    assert.equal(fork.status, StatusBlocked);
    assert.equal(fork.diagnostics[0].code, 'fork-unsupported');
    assert.equal(state.calls.length, 0);

    const otherPush = await collectCiEvidence(
      options({ baseRef: 'release', ref: 'refs/heads/release' }),
    );
    assert.equal(otherPush.status, StatusBlocked);
    assert.equal(otherPush.diagnostics[0].code, 'non-main-push-unsupported');
  }));

test('validation and provenance failures fail closed with stable statuses', () =>
  withScenario(async ({ options }) => {
    const invalidCases = [
      [{ event: 'workflow_dispatch' }, 'provenance-invalid'],
      [{ headSha: 'short' }, 'provenance-invalid'],
      [
        {
          event: 'pull_request',
          prNumber: '42',
          ref: 'refs/heads/main',
        },
        'provenance-invalid',
      ],
      [{ prNumber: '12' }, 'provenance-invalid'],
    ];
    for (const [overrides, code] of invalidCases) {
      const evidence = await collectCiEvidence(options(overrides));
      assert.equal(evidence.status, StatusInvalid);
      assert.equal(evidence.diagnostics[0].code, code);
    }

    const missingToken = await collectCiEvidence(options({ token: '' }));
    assert.equal(missingToken.status, StatusBlocked);
    assert.equal(missingToken.exitCode, ExitBlocked);
    assert.equal(missingToken.diagnostics[0].code, 'auth-missing');

    for (const coverage of [
      { ...coverageSummary(), scope: 'partial' },
      {
        schemaVersion: 1,
        scope: 'full',
        reports: [{ ...coverageSummary().reports[0], sha256: 'bad' }],
      },
      undefined,
    ]) {
      const result = await collectCiEvidence(
        options({ coverageSummary: coverage }),
      );
      assert.equal(result.status, StatusUnavailable);
      assert.equal(result.diagnostics[0].code, 'coverage-unavailable');
    }

    const gitFailure = await collectCiEvidence(
      options({
        verifyGit: async () => {
          throw new Error('checkout does not match candidate');
        },
      }),
    );
    assert.equal(gitFailure.status, StatusUnavailable);
    assert.equal(gitFailure.diagnostics[0].code, 'git-provenance');

    const missingMetadata = await collectCiEvidence(
      options({ metadataPath: join('/tmp', 'missing-sonar-metadata.txt') }),
    );
    assert.equal(missingMetadata.status, StatusUnavailable);
    assert.equal(
      missingMetadata.diagnostics[0].code,
      'scanner-metadata-invalid',
    );
  }));

test('task, attribution, gate and findings failures distinguish unavailable from gate failures', () =>
  withScenario(async ({ state, options }) => {
    state.taskError = new SonarApiError('bad credentials', {
      authentication: true,
    });
    const authTask = await collectCiEvidence(options());
    assert.equal(authTask.status, StatusBlocked);
    assert.equal(authTask.diagnostics[0].code, 'auth-rejected');

    state.taskError = null;
    state.task = {
      ...state.task,
      status: 'FAILED',
      analysisId: '',
      errorMessage: 'processing failed',
    };
    const failedAnalysisTask = await collectCiEvidence(options());
    assert.equal(failedAnalysisTask.status, StatusUnavailable);
    assert.equal(failedAnalysisTask.diagnostics[0].code, 'task-failed');
    assert.equal(failedAnalysisTask.task.status, 'FAILED');

    state.task = {
      ...state.task,
      status: 'SUCCESS',
      analysisId: 'analysis-1',
      errorMessage: '',
    };
    state.latest = { key: 'analysis-1', revision: 'e'.repeat(40) };
    const stale = await collectCiEvidence(options());
    assert.equal(stale.status, StatusUnavailable);
    assert.equal(stale.diagnostics[0].code, 'analysis-attribution');

    state.latest = { key: 'analysis-2', revision: headSha };
    const wrongAnalysis = await collectCiEvidence(options());
    assert.equal(wrongAnalysis.status, StatusUnavailable);
    assert.equal(wrongAnalysis.diagnostics[0].code, 'analysis-attribution');

    state.latest = { key: 'analysis-1', revision: headSha };
    state.gate = { rawStatus: 'ERROR', conditions: [] };
    const gateFailed = await collectCiEvidence(options());
    assert.equal(gateFailed.status, StatusGateFailed);
    assert.equal(gateFailed.exitCode, ExitGateFailed);
    assert.equal(gateFailed.gate.status, 'failed');
    assert.equal(gateFailed.diagnostics[0].code, 'gate-failed');

    state.gate = { rawStatus: 'WARN', conditions: [] };
    const gateWarning = await collectCiEvidence(options());
    assert.equal(gateWarning.status, StatusGateFailed);

    state.gate = { rawStatus: 'BOGUS', conditions: [] };
    const unknownGate = await collectCiEvidence(options());
    assert.equal(unknownGate.status, StatusUnavailable);
    assert.equal(unknownGate.diagnostics.at(-1).code, 'gate-status-unknown');

    state.gate = { rawStatus: 'OK', conditions: [] };
    state.issuesError = new Error('issues timeout');
    const issuesFailed = await collectCiEvidence(options());
    assert.equal(issuesFailed.status, StatusUnavailable);
    assert.equal(issuesFailed.findingsStatus, 'unavailable');
    assert.equal(issuesFailed.diagnostics.at(-1).code, 'findings-evidence');

    state.issuesError = null;
    state.issues = [findingIssue()];
    const findingsWarning = await collectCiEvidence(options());
    assert.equal(findingsWarning.status, StatusPassed);
    assert.equal(findingsWarning.findingsTotal, 1);
    assert.equal(
      findingsWarning.diagnostics.find(
        (item) => item.code === 'findings-present',
      )?.severity,
      'warning',
    );

    state.issues = [
      {
        ...state.issues[0],
        project: 'other-project',
      },
    ];
    const invalidFindings = await collectCiEvidence(options());
    assert.equal(invalidFindings.status, StatusUnavailable);
    assert.equal(invalidFindings.findingsStatus, 'unavailable');
    assert.equal(invalidFindings.diagnostics.at(-1).code, 'findings-invalid');
  }));

test('PR revision evidence fails closed when missing, stale or mismatched', () =>
  withScenario(async ({ state, options }) => {
    const base = options({
      event: 'pull_request',
      headRef: 'feat/context',
      ref: 'refs/pull/42/merge',
      prNumber: '42',
    });
    state.task = {
      ...state.task,
      pullRequest: '42',
      branch: 'feat/context',
      scannerContext:
        'Project scanner properties:\n - sonar.branch.name=feat/context\n',
    };
    const missingRevision = await collectCiEvidence(base);
    assert.equal(missingRevision.status, StatusUnavailable);
    assert.equal(
      missingRevision.diagnostics[0].code,
      'pr-revision-unavailable',
    );

    state.task.scannerContext = ` - sonar.scm.revision=${'f'.repeat(40)}\n`;
    const mismatchedRevision = await collectCiEvidence(base);
    assert.equal(mismatchedRevision.status, StatusUnavailable);
    assert.equal(
      mismatchedRevision.diagnostics[0].code,
      'pr-revision-mismatch',
    );

    state.task.scannerContext = ` - sonar.scm.revision=${headSha}\n`;
    state.task.pullRequest = '99';
    const wrongTaskPr = await collectCiEvidence(base);
    assert.equal(wrongTaskPr.status, StatusUnavailable);
    assert.equal(wrongTaskPr.diagnostics[0].code, 'task-failed');

    state.task.pullRequest = '42';
    state.pr = null;
    const missingPr = await collectCiEvidence(base);
    assert.equal(missingPr.status, StatusUnavailable);
    assert.equal(missingPr.diagnostics[0].code, 'pr-evidence-unavailable');

    state.pr = {
      key: '42',
      commitSha: 'e'.repeat(40),
      gateStatus: 'OK',
      target: 'main',
    };
    const stalePr = await collectCiEvidence(base);
    assert.equal(stalePr.status, StatusUnavailable);
    assert.equal(stalePr.diagnostics[0].code, 'pr-revision-mismatch');

    state.pr = {
      key: '42',
      commitSha: headSha,
      gateStatus: 'OK',
      target: 'other',
    };
    const wrongBase = await collectCiEvidence(base);
    assert.equal(wrongBase.status, StatusUnavailable);
    assert.equal(wrongBase.diagnostics[0].code, 'pr-base-mismatch');
  }));

test('rechecks target attribution after paginated findings retrieval and rejects races', () =>
  withScenario(async ({ state, options }) => {
    state.issues = [findingIssue()];
    state.latestSequence = [
      { key: 'analysis-1', revision: headSha },
      { key: 'analysis-2', revision: headSha },
    ];
    const pushRace = await collectCiEvidence(options());
    assert.equal(pushRace.status, StatusUnavailable);
    assert.equal(pushRace.findingsStatus, 'unavailable');
    assert.equal(pushRace.findingsTotal, 0);
    assert.deepEqual(pushRace.findings, []);
    assert.equal(pushRace.diagnostics.at(-1).code, 'findings-attribution');

    const prBase = options({
      event: 'pull_request',
      headRef: 'feat/context',
      ref: 'refs/pull/42/merge',
      prNumber: '42',
    });
    state.task = {
      ...state.task,
      pullRequest: '42',
      scannerContext: ` - sonar.scm.revision=${headSha}\n`,
    };
    state.latestSequence = null;
    state.latest = { key: 'analysis-1', revision: headSha };
    state.prSequence = [
      { key: '42', commitSha: headSha, gateStatus: 'OK', target: 'main' },
      {
        key: '42',
        commitSha: 'e'.repeat(40),
        gateStatus: 'OK',
        target: 'main',
      },
    ];
    state.issues = [
      findingIssue('issue-2', {
        rule: 'ts:S2',
        component: `${config.projectKey}:src/b.ts`,
        line: 4,
        message: 'Fix PR issue',
      }),
    ];
    const prRace = await collectCiEvidence(prBase);
    assert.equal(prRace.status, StatusUnavailable);
    assert.equal(prRace.findingsStatus, 'unavailable');
    assert.equal(prRace.findingsTotal, 0);
    assert.deepEqual(prRace.findings, []);
    assert.equal(prRace.diagnostics.at(-1).code, 'findings-attribution');
  }));

test('verifies exact checkout, clean tracked tree and base commit provenance using git', () => {
  const root = makeTempDir('sonar-ci-git-');
  try {
    const git = createGitRunner(root);
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.test']);
    git(['config', 'user.name', 'Test User']);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/a.ts'), 'export const a = 1;\n');
    git(['add', '.']);
    git(['commit', '-m', 'base']);
    const first = git(['rev-parse', 'HEAD']);
    writeFileSync(join(root, 'src/a.ts'), 'export const a = 2;\n');
    git(['add', '.']);
    git(['commit', '-m', 'head']);
    const second = git(['rev-parse', 'HEAD']);

    assert.deepEqual(
      verifyCiGitProvenance(root, { headSha: second, baseSha: first }),
      { headSha: second, baseSha: first },
    );
    assert.throws(
      () => verifyCiGitProvenance(root, { headSha: first, baseSha: second }),
      /does not match expected candidate/,
    );
    assert.throws(
      () =>
        verifyCiGitProvenance(root, {
          headSha: second,
          baseSha: 'f'.repeat(40),
        }),
      /failed/,
    );
    writeFileSync(join(root, 'src/a.ts'), 'dirty\n');
    assert.throws(
      () => verifyCiGitProvenance(root, { headSha: second, baseSha: first }),
      /tracked modifications/,
    );
  } finally {
    cleanupTempDir(root);
  }
});

test('CI evidence CLI help and token argument rejection are offline', async () => {
  const stdout = createCaptureStream();
  const stderr = createCaptureStream();
  assert.equal(await runCiCli(['--help'], { stdout, stderr }), 0);
  assert.match(stdout.data, /ci-evidence/);
  const code = await runCiCli(['--token', 'hidden-value'], {
    stdout,
    stderr,
  });
  assert.equal(code, 1);
  assert.doesNotMatch(stderr.data, /hidden-value/);
});
