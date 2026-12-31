import assert from 'node:assert/strict';
import test from 'node:test';
import { SonarApiClient, SonarApiError } from './ci-api.mjs';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

test('API client requires approved HTTPS origin and rejects redirects before credential forwarding', async () => {
  assert.throws(
    () => new SonarApiClient({ baseUrl: 'http://sonarcloud.io' }),
    /must be https:\/\/sonarcloud\.io/,
  );
  assert.throws(
    () => new SonarApiClient({ baseUrl: 'https://example.com' }),
    /must be https:\/\/sonarcloud\.io/,
  );
  let calls = 0;
  const client = new SonarApiClient({
    organization: 'org',
    projectKey: 'project',
    token: 'secret-token',
    fetchImpl: async (_url, init) => {
      calls += 1;
      assert.equal(init.redirect, 'manual');
      assert.match(init.headers.Authorization, /Bearer secret-token/);
      return {
        status: 302,
        ok: false,
        async text() {
          return '';
        },
      };
    },
  });
  await assert.rejects(
    () => client.getTask('task-1'),
    (error) =>
      error instanceof SonarApiError &&
      error.code === 'redirect-rejected' &&
      !error.message.includes('secret-token'),
  );
  assert.equal(calls, 1);
});

test('API client redacts credentials and rejects unsupported PR branch queries', async () => {
  const client = new SonarApiClient({
    organization: 'org',
    projectKey: 'project',
    token: 'secret-token',
    fetchImpl: async () =>
      jsonResponse({ errors: [{ msg: 'bad secret-token' }] }, 401),
  });
  await assert.rejects(
    () => client.checkOrganization('org'),
    (error) =>
      error instanceof SonarApiError &&
      error.authentication &&
      !error.message.includes('secret-token'),
  );
  const branchClient = new SonarApiClient({
    organization: 'org',
    projectKey: 'project',
    fetchImpl: async () => jsonResponse({}),
  });
  await assert.rejects(
    () =>
      branchClient.searchAnalyses({
        branch: 'main',
        pullRequest: 42,
      }),
    /does not support pullRequest/,
  );
  await assert.rejects(
    () => branchClient.searchAnalyses({}),
    /requires branch/,
  );
});

test('API client strictly validates PR lists, scanner context and analysis mode evidence', async () => {
  let document = {
    pullRequests: [
      {
        key: '42',
        commit: { sha: 'a'.repeat(40) },
        status: { qualityGateStatus: 'OK' },
        target: 'main',
      },
    ],
  };
  const client = new SonarApiClient({
    organization: 'org',
    projectKey: 'project',
    fetchImpl: async () => jsonResponse(document),
  });
  const pr = await client.getPullRequest({ prNumber: '42' });
  assert.deepEqual(pr, {
    key: '42',
    commitSha: 'a'.repeat(40),
    gateStatus: 'OK',
    target: 'main',
  });
  document = { pullRequests: 'bad' };
  await assert.rejects(
    () => client.getPullRequest({ prNumber: '42' }),
    /malformed pullRequests/,
  );
  document = { pullRequests: [{ key: '42' }, { key: '42' }] };
  await assert.rejects(
    () => client.getPullRequest({ prNumber: '42' }),
    /duplicate PR/,
  );
  document = { pullRequests: [{ key: '' }] };
  await assert.rejects(
    () => client.getPullRequest({ prNumber: '42' }),
    /without a key/,
  );

  let settingsDocument = {
    settings: [{ key: 'sonar.autoscan.enabled', value: false }],
  };
  const modeClient = new SonarApiClient({
    organization: 'org',
    projectKey: 'project',
    fetchImpl: async () => jsonResponse(settingsDocument),
  });
  assert.equal((await modeClient.checkAnalysisMode()).mode, 'ci-based');
  settingsDocument = { settings: [] };
  assert.equal((await modeClient.checkAnalysisMode()).mode, 'unknown');
  settingsDocument = {
    settings: [
      { key: 'sonar.autoscan.enabled', value: false },
      { key: 'sonar.autoscan.enabled', value: true },
    ],
  };
  await assert.rejects(
    () => modeClient.checkAnalysisMode(),
    /duplicate settings/,
  );

  document = {
    task: {
      id: 'task-1',
      status: 'SUCCESS',
      analysisId: 'analysis-1',
      componentKey: 'project',
      pullRequest: '42',
      branch: 'feat/example',
      type: 'REPORT',
      scannerContext: ' - sonar.scm.revision=' + 'a'.repeat(40),
    },
  };
  const taskClient = new SonarApiClient({
    organization: 'org',
    projectKey: 'project',
    fetchImpl: async () => jsonResponse(document),
  });
  const task = await taskClient.getTask('task-1');
  assert.equal(task.pullRequest, '42');
  assert.match(task.scannerContext, /sonar\.scm\.revision=/);
});

test('API client paginates issues and rejects duplicate or malformed pages', async () => {
  const client = new SonarApiClient({
    organization: 'org',
    projectKey: 'project',
    fetchImpl: async (url) => {
      const page = Number(url.searchParams.get('p'));
      return jsonResponse({
        issues: page === 1 ? [{ key: 'issue-1' }] : [{ key: 'issue-2' }],
        paging: { pageIndex: page, pageSize: 1, total: 2 },
      });
    },
  });
  const issues = await client.searchIssues({ branch: 'main' });
  assert.deepEqual(
    issues.map((item) => item.key),
    ['issue-1', 'issue-2'],
  );

  const duplicateClient = new SonarApiClient({
    organization: 'org',
    projectKey: 'project',
    fetchImpl: async (url) => {
      const page = Number(url.searchParams.get('p'));
      return jsonResponse({
        issues: [{ key: 'issue-1' }],
        paging: { pageIndex: page, pageSize: 1, total: 2 },
      });
    },
  });
  await assert.rejects(
    () => duplicateClient.searchIssues({ branch: 'main' }),
    /duplicate issue key/,
  );

  const malformedClient = new SonarApiClient({
    organization: 'org',
    projectKey: 'project',
    fetchImpl: async () =>
      jsonResponse({ issues: [], paging: { pageIndex: 2 } }),
  });
  await assert.rejects(
    () => malformedClient.searchIssues({ branch: 'main' }),
    /invalid paging metadata/,
  );
  await assert.rejects(
    () => client.searchIssues({ branch: 'main', pullRequest: 42 }),
    /exactly one/,
  );
});
