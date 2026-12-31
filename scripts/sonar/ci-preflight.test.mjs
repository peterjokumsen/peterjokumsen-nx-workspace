import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCaptureStream } from '../ci/test-helpers.mjs';
import { SonarApiError } from './ci-api.mjs';
import {
  ExitBlocked,
  ExitInvalid,
  ExitSuccess,
  StatusBlocked,
  StatusPassed,
  StatusUnavailable,
  loadCiConfig,
} from './ci-contract.mjs';
import {
  CI_PREFLIGHT_CONTRACT,
  collectCiPreflight,
  runPreflightCli,
} from './ci-preflight.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const config = loadCiConfig(workspaceRoot);
const repository = 'peterjokumsen/peterjokumsen-nx-workspace';

function createApi(overrides = {}) {
  const state = { calls: [] };
  const api = {
    async checkOrganization() {
      state.calls.push('organization');
      return { subscription: 'FREE', visibility: 'public' };
    },
    async checkProject() {
      state.calls.push('project');
      return {
        key: config.projectKey,
        organization: config.organization,
        qualifier: 'TRK',
        visibility: 'public',
      };
    },
    async checkAnalysisMode() {
      state.calls.push('analysis-mode');
      return { mode: 'ci-based', settingPresent: true };
    },
    ...overrides,
  };
  return { api, state };
}

function options(api, overrides = {}) {
  return {
    repoRoot: workspaceRoot,
    config,
    token: 'ci-ephemeral-token',
    repository,
    event: 'push',
    baseRef: 'main',
    headRef: 'main',
    headRepo: repository,
    prNumber: '',
    api,
    now: () => new Date('2026-12-30T12:00:00.000Z'),
    ...overrides,
  };
}

test('allows main push and main-targeted same-repository PR on FREE and OSS plans', async () => {
  const free = createApi();
  const push = await collectCiPreflight(options(free.api));
  assert.equal(push.contract, CI_PREFLIGHT_CONTRACT);
  assert.equal(push.status, StatusPassed);
  assert.equal(push.exitCode, ExitSuccess);
  assert.equal(push.capability.plan, 'FREE');
  assert.equal(push.capability.projectVisibility, 'public');
  assert.equal(push.capability.analysisMode, 'ci-based');
  assert.equal(push.eligibility.ciAnalysis, 'eligible');

  const pr = await collectCiPreflight(
    options(free.api, {
      event: 'pull_request',
      baseRef: 'main',
      headRef: 'feat/example',
      prNumber: '42',
    }),
  );
  assert.equal(pr.status, StatusPassed);
  assert.equal(pr.provenance.prNumber, 42);
  assert.equal(pr.eligibility.target, 'pull-request-main');

  const oss = createApi({
    async checkOrganization() {
      return { subscription: 'OSS', visibility: 'public' };
    },
  });
  const ossResult = await collectCiPreflight(options(oss.api));
  assert.equal(ossResult.status, StatusPassed);
  assert.equal(ossResult.capability.plan, 'OSS');
});

test('explicitly defers stacked PRs, forks and non-main pushes before API calls', async () => {
  const cases = [
    [
      {
        event: 'pull_request',
        baseRef: 'feat/367-sonar-local',
        headRef: 'feat/367-sonar-ci-migration',
        prNumber: '42',
      },
      'stack-base-unsupported',
    ],
    [
      {
        event: 'pull_request',
        headRef: 'feat/example',
        headRepo: 'someone/fork',
        prNumber: '42',
      },
      'fork-unsupported',
    ],
    [{ baseRef: 'release' }, 'non-main-push-unsupported'],
  ];
  for (const [overrides, code] of cases) {
    const { api, state } = createApi();
    const evidence = await collectCiPreflight(options(api, overrides));
    assert.equal(evidence.status, StatusBlocked);
    assert.equal(evidence.exitCode, ExitBlocked);
    assert.equal(evidence.diagnostics[0].code, code);
    assert.equal(state.calls.length, 0);
  }
});

test('blocks unsupported plans, analysis modes, missing auth and project mismatches', async () => {
  const missingAuth = await collectCiPreflight(
    options(createApi().api, { token: '' }),
  );
  assert.equal(missingAuth.status, StatusBlocked);
  assert.equal(missingAuth.diagnostics[0].code, 'auth-missing');

  const unknownPlan = createApi({
    async checkOrganization() {
      return { subscription: 'MYSTERY', visibility: 'public' };
    },
  });
  const plan = await collectCiPreflight(options(unknownPlan.api));
  assert.equal(plan.status, StatusBlocked);
  assert.equal(plan.diagnostics[0].code, 'plan-unknown');

  const ossPrivate = await createApi({
    async checkOrganization() {
      return { subscription: 'OSS', visibility: 'private' };
    },
  });
  const ossResult = await collectCiPreflight(
    options(ossPrivate.api, {
      api: {
        ...ossPrivate.api,
        async checkProject() {
          return {
            key: config.projectKey,
            organization: config.organization,
            qualifier: 'TRK',
            visibility: 'private',
          };
        },
      },
    }),
  );
  assert.equal(ossResult.status, StatusBlocked);
  assert.equal(ossResult.diagnostics[0].code, 'project-visibility-ineligible');

  const automatic = createApi({
    async checkAnalysisMode() {
      return { mode: 'automatic', settingPresent: true };
    },
  });
  const auto = await collectCiPreflight(options(automatic.api));
  assert.equal(auto.status, StatusBlocked);
  assert.equal(auto.diagnostics[0].code, 'auto-analysis-enabled');

  const unknownMode = createApi({
    async checkAnalysisMode() {
      return { mode: 'unknown', settingPresent: false };
    },
  });
  const mode = await collectCiPreflight(options(unknownMode.api));
  assert.equal(mode.status, StatusBlocked);
  assert.equal(mode.diagnostics[0].code, 'analysis-mode-unknown');

  const mismatch = createApi({
    async checkProject() {
      return {
        key: 'other_project',
        organization: config.organization,
        qualifier: 'TRK',
        visibility: 'public',
      };
    },
  });
  const project = await collectCiPreflight(options(mismatch.api));
  assert.equal(project.status, StatusBlocked);
  assert.equal(project.diagnostics[0].code, 'project-mismatch');

  const authError = createApi({
    async checkOrganization() {
      throw new SonarApiError('bad credentials', { authentication: true });
    },
  });
  const auth = await collectCiPreflight(options(authError.api));
  assert.equal(auth.status, StatusBlocked);
  assert.equal(auth.diagnostics[0].code, 'auth-rejected');

  const unavailable = createApi({
    async checkOrganization() {
      throw new Error('network timeout');
    },
  });
  const failed = await collectCiPreflight(options(unavailable.api));
  assert.equal(failed.status, StatusUnavailable);
  assert.match(failed.diagnostics[0].message, /network timeout/);
});

test('preflight CLI validates args without leaking token arguments', async () => {
  const stdout = createCaptureStream();
  const stderr = createCaptureStream();
  assert.equal(
    await runPreflightCli(['--help'], { stdout, stderr }),
    ExitSuccess,
  );
  assert.match(stdout.data, /ci-preflight/);
  const code = await runPreflightCli(['--token', 'hidden-value'], {
    stdout,
    stderr,
  });
  assert.equal(code, ExitInvalid);
  assert.doesNotMatch(stderr.data, /hidden-value/);
});

test('preflight CLI invalid provenance is structured and non-zero', async () => {
  const stdout = createCaptureStream();
  const stderr = createCaptureStream();
  const code = await runPreflightCli(
    [
      '--repo-root',
      workspaceRoot,
      '--event',
      'pull_request',
      '--repository',
      repository,
      '--base-ref',
      'main',
      '--head-ref',
      'feat/example',
      '--head-repo',
      'someone/fork',
      '--pr-number',
      '42',
    ],
    { stdout, stderr, env: { SONAR_TOKEN: 'token' } },
  );
  assert.equal(code, ExitBlocked);
  const evidence = JSON.parse(stdout.data);
  assert.equal(evidence.status, StatusBlocked);
  assert.equal(evidence.diagnostics[0].code, 'fork-unsupported');
});
