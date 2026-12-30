import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  classifyAzureFailure,
  executePreviewCleanup,
  planPreviewCleanup,
} from './cleanup-executor.mjs';
import { loadDeploymentConfig } from './config.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const scriptPath = join(
  workspaceRoot,
  'scripts/deployment/cleanup-executor.mjs',
);
const config = loadDeploymentConfig(workspaceRoot);

function fakeAz(handler) {
  const calls = [];
  const runAz = (args) => {
    calls.push(args);
    return handler(args);
  };
  return { calls, runAz };
}

function assertListingProviderFailure(stderr) {
  const provider = fakeAz(() => ({ status: 1, stderr }));
  assert.throws(
    () =>
      executePreviewCleanup({
        config,
        appName: 'blog',
        prNumber: 42,
        runAz: provider.runAz,
      }),
    /Azure preview cleanup failed while listing preview environments/,
    stderr,
  );
}

test('verified missing Azure resource on environment list is idempotent success', () => {
  const { calls, runAz } = fakeAz(() => ({
    status: 1,
    stdout: '',
    stderr:
      "ERROR: (ResourceNotFound) The Resource 'blog-static-web-app' under resource group 'blog-swa-rg' was not found.",
  }));
  const result = executePreviewCleanup({
    config,
    appName: 'blog',
    prNumber: 42,
    runAz,
  });
  assert.equal(result.status, 'absent');
  assert.equal(result.deleted, false);
  assert.match(
    result.reason,
    /verified missing resource is idempotent cleanup success/i,
  );
  assert.equal(calls.length, 1);
  assert.equal(
    classifyAzureFailure({ status: 1, stderr: 'ResourceNotFound' }),
    'missing',
  );
});

test('missing resource group is idempotent success but authorization failure is not masked', () => {
  const missingGroup = fakeAz(() => ({
    status: 1,
    stderr:
      "ERROR: (ResourceGroupNotFound) Resource group 'blog-swa-rg' could not be found.",
  }));
  assert.equal(
    executePreviewCleanup({
      config,
      appName: 'blog',
      prNumber: 42,
      runAz: missingGroup.runAz,
    }).status,
    'absent',
  );

  for (const stderr of [
    'ERROR: (AuthorizationFailed) The client does not have authorization to perform this action.',
    'ERROR: Please run az login to setup account.',
    'ERROR: (SubscriptionNotFound) The subscription could not be found.',
    'ERROR: The command failed with an unexpected service error.',
  ]) {
    assertListingProviderFailure(stderr);
  }
});

test('missing preview is verified success without attempting deletion', () => {
  const { calls, runAz } = fakeAz(() => ({
    status: 0,
    stdout: '0\n',
    stderr: '',
  }));
  const result = executePreviewCleanup({
    config,
    appName: 'bullet-journal',
    prNumber: 42,
    runAz,
  });
  assert.equal(result.status, 'absent');
  assert.equal(result.deleted, false);
  assert.match(
    result.reason,
    /verified missing preview is idempotent cleanup success/i,
  );
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('list'));
});

test('existing preview is deleted and missing delete target is idempotent success', () => {
  const deleted = fakeAz((args) =>
    args.includes('list')
      ? { status: 0, stdout: '1\n', stderr: '' }
      : { status: 0, stdout: '', stderr: '' },
  );
  const result = executePreviewCleanup({
    config,
    appName: 'bb-score',
    prNumber: 42,
    runAz: deleted.runAz,
  });
  assert.equal(result.status, 'deleted');
  assert.equal(result.deleted, true);
  assert.equal(deleted.calls.length, 2);
  assert.ok(deleted.calls[1].includes('--method'));
  assert.ok(deleted.calls[1].includes('delete'));
  assert.ok(
    deleted.calls[1].some(
      (arg) =>
        typeof arg === 'string' &&
        arg.includes('/resourceGroups/bb-score-swa-rg/') &&
        arg.includes(
          '/providers/Microsoft.Web/staticSites/bb-score-static-web-app/builds/42?api-version=2024-04-01',
        ),
    ),
  );

  const racedDelete = fakeAz((args) =>
    args.includes('list')
      ? { status: 0, stdout: '1\n', stderr: '' }
      : { status: 1, stderr: 'ERROR: (ResourceNotFound) was not found.' },
  );
  const raced = executePreviewCleanup({
    config,
    appName: 'bb-score',
    prNumber: 42,
    runAz: racedDelete.runAz,
  });
  assert.equal(raced.status, 'absent');
  assert.equal(raced.deleted, false);
});

test('delete provider failure is not masked and invalid Azure output fails closed', () => {
  const deleteForbidden = fakeAz((args) =>
    args.includes('list')
      ? { status: 0, stdout: '1\n', stderr: '' }
      : {
          status: 1,
          stderr: 'ERROR: (Forbidden) The caller does not have permission.',
        },
  );
  assert.throws(
    () =>
      executePreviewCleanup({
        config,
        appName: 'blog',
        prNumber: 42,
        runAz: deleteForbidden.runAz,
      }),
    /Azure preview cleanup failed while closing the preview environment/,
  );

  const invalidCount = fakeAz(() => ({
    status: 0,
    stdout: 'not-a-number',
    stderr: '',
  }));
  assert.throws(
    () =>
      executePreviewCleanup({
        config,
        appName: 'blog',
        prNumber: 42,
        runAz: invalidCount.runAz,
      }),
    /invalid preview environment count/,
  );
});

test('disabled cleanup and invalid PR numbers never touch Azure', () => {
  const { calls, runAz } = fakeAz(() => {
    throw new Error('az must not be called');
  });
  const skipped = executePreviewCleanup({
    config,
    appName: 'family-quest',
    prNumber: 42,
    runAz,
  });
  assert.equal(skipped.status, 'skipped');
  assert.equal(calls.length, 0);
  assert.throws(
    () => planPreviewCleanup({ config, appName: 'blog', prNumber: 0 }),
    /positive pull request number/,
  );
  assert.throws(
    () =>
      planPreviewCleanup({ config, appName: 'blog', prNumber: 'production' }),
    /positive pull request number/,
  );
});

test('CLI plan output uses registry resources without touching Azure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-plan-'));
  try {
    const outputs = join(dir, 'outputs.txt');
    const blog = spawnSync(
      process.execPath,
      [
        scriptPath,
        'plan',
        '--app',
        'blog',
        '--pr',
        '42',
        '--workspace-root',
        workspaceRoot,
        '--github-output',
        outputs,
      ],
      { cwd: workspaceRoot, encoding: 'utf8' },
    );
    assert.equal(blog.status, 0, blog.stderr);
    const blogOutputs = readFileSync(outputs, 'utf8');
    assert.match(blogOutputs, /skip=No/);
    assert.match(blogOutputs, /environment_name=42/);
    assert.match(blogOutputs, /swa_name=blog-static-web-app/);
    assert.match(blogOutputs, /resource_group=blog-swa-rg/);
    assert.doesNotMatch(blogOutputs, /environment_name=production/);
    assert.doesNotMatch(blogOutputs, /preview-static-web-app|preview-swa-rg/);
    assert.doesNotMatch(blogOutputs, /bb-score|bullet-journal/);

    const familyQuest = spawnSync(
      process.execPath,
      [
        scriptPath,
        'plan',
        '--app',
        'family-quest',
        '--pr',
        '42',
        '--workspace-root',
        workspaceRoot,
      ],
      { cwd: workspaceRoot, encoding: 'utf8' },
    );
    assert.equal(familyQuest.status, 0, familyQuest.stderr);
    assert.match(familyQuest.stdout, /"skip":"Yes"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('provider failures without verified Azure not-found codes are never masked as missing', () => {
  for (const stderr of [
    'ERROR: The subscription could not be found.',
    'ERROR: The static web app could not be found.',
    'ERROR: (ServiceUnavailable) The service is temporarily unavailable.',
    'ERROR: (InvalidAuthenticationToken) The access token has expired.',
  ]) {
    assertListingProviderFailure(stderr);
  }
  assert.equal(
    classifyAzureFailure({
      status: 1,
      stderr: 'ERROR: (ResourceGroupNotFound) missing',
    }),
    'missing',
  );
});

test('cleanup targets exact PR native preview on the same app SWA, never production or another app', () => {
  const scenarios = [
    {
      appName: 'blog',
      prNumber: 42,
      swaName: 'blog-static-web-app',
      resourceGroup: 'blog-swa-rg',
      forbidden: [
        'blog-preview-static-web-app',
        'bb-score-static-web-app',
        'production',
      ],
    },
    {
      appName: 'blog',
      prNumber: 43,
      swaName: 'blog-static-web-app',
      resourceGroup: 'blog-swa-rg',
      forbidden: ['production', '42'],
    },
    {
      appName: 'bb-score',
      prNumber: 42,
      swaName: 'bb-score-static-web-app',
      resourceGroup: 'bb-score-swa-rg',
      forbidden: ['blog-static-web-app', 'production'],
    },
  ];
  for (const scenario of scenarios) {
    const { calls, runAz } = fakeAz((args) =>
      args.includes('list')
        ? { status: 0, stdout: '1\n', stderr: '' }
        : { status: 0, stdout: '', stderr: '' },
    );
    executePreviewCleanup({
      config,
      appName: scenario.appName,
      prNumber: scenario.prNumber,
      runAz,
    });
    assert.equal(calls.length, 2);
    for (const args of calls) {
      const command = args.join(' ');
      assert.ok(command.includes(scenario.swaName));
      assert.ok(command.includes(scenario.resourceGroup));
      for (const forbidden of scenario.forbidden) {
        assert.ok(!command.includes(forbidden));
      }
    }
    assert.ok(
      calls[0].some((arg) => arg.includes(`[?name=='${scenario.prNumber}']`)),
    );
    assert.ok(calls[1].includes('--method'));
    assert.ok(calls[1].includes('delete'));
    assert.ok(
      calls[1].some(
        (arg) =>
          typeof arg === 'string' &&
          arg.includes(
            `/${scenario.swaName}/builds/${scenario.prNumber}?api-version=2024-04-01`,
          ),
      ),
    );
  }
});

test('disabled applications and non-canonical PR IDs never touch Azure', () => {
  const disabledConfig = structuredClone(config);
  const blog = disabledConfig.applications.find((app) => app.name === 'blog');
  blog.enabled = false;
  const { calls, runAz } = fakeAz(() => {
    throw new Error('az must not be called');
  });
  const skipped = executePreviewCleanup({
    config: disabledConfig,
    appName: 'blog',
    prNumber: 42,
    runAz,
  });
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.deleted, false);
  assert.match(skipped.reason, /disabled/i);
  assert.equal(calls.length, 0);

  for (const invalidPr of ['042', '1e2', ' 42 ', '42.0', '0x2a', '', -1]) {
    assert.throws(
      () =>
        planPreviewCleanup({ config, appName: 'blog', prNumber: invalidPr }),
      /positive pull request number/,
      String(invalidPr),
    );
  }
});
