import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  REPOSITORY_ROOT,
  TEST_REPOSITORY,
  TEST_SUBSCRIPTION,
  TEST_TENANT,
  writeSyntheticWorkspace,
} from './onboarding-fixtures.mjs';

const FAKE_CLI_SOURCE = `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const statePath = process.env.FAKE_ONBOARDING_STATE;
const state = JSON.parse(readFileSync(statePath, 'utf8'));
const args = process.argv.slice(2);
const tool = args.shift();
const save = () => writeFileSync(statePath, JSON.stringify(state));
const log = () => appendFileSync(statePath + '.calls', JSON.stringify({ tool, args }) + '\\n');
const out = (value) => process.stdout.write(JSON.stringify(value));
const fail = (message) => { process.stderr.write(message + '\\n'); process.exit(1); };
const flag = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const nextId = (prefix) => { state.counter = (state.counter || 0) + 1; return prefix + '-' + state.counter; };
const readStdin = () => readFileSync(0, 'utf8');
log();
if (tool === 'az') {
  if (args[0] === 'account' && args[1] === 'show') { out(state.account); }
  else if (args[0] === 'group' && args[1] === 'show') {
    if (!state.resourceGroup) fail('ERROR: (ResourceGroupNotFound) missing');
    out(state.resourceGroup);
  } else if (args[0] === 'staticwebapp' && args[1] === 'show') {
    if (!state.staticWebApp) fail('ERROR: (StaticWebAppNotFound) missing');
    const swa = state.staticWebApp;
    out({ id: swa.id, name: swa.name, sku: { name: swa.skuName, tier: swa.skuTier }, properties: { stagingEnvironmentPolicy: swa.stagingEnvironmentPolicy } });
  } else if (args[0] === 'deployment' && args[1] === 'sub' && args[2] === 'create') {
    if (args.includes('--mode')) fail('az deployment sub create does not support --mode');
    const parameters = {};
    const parameterIndex = args.indexOf('--parameters');
    for (let index = parameterIndex + 1; index < args.length && !args[index].startsWith('--'); index += 1) {
      const [key, ...rest] = args[index].split('=');
      parameters[key] = rest.join('=');
    }
    const appName = parameters.appName;
    const resourceGroup = appName + '-swa-rg';
    const swaName = appName + '-static-web-app';
    state.resourceGroup = {
      id: '/subscriptions/' + state.account.subscriptionId + '/resourceGroups/' + resourceGroup,
      name: resourceGroup,
      location: parameters.location,
    };
    state.staticWebApp = {
      id: '/subscriptions/' + state.account.subscriptionId + '/resourceGroups/' + resourceGroup + '/providers/Microsoft.Web/staticSites/' + swaName,
      name: swaName,
      resourceGroup,
      skuName: 'Free',
      skuTier: 'Free',
      stagingEnvironmentPolicy: parameters.stagingEnvironmentPolicy || 'Enabled',
    };
    save();
    out({ properties: { provisioningState: 'Succeeded' } });
  } else if (args[0] === 'deployment' && args[1] === 'sub' && args[2] === 'what-if') {
    out({ changes: [] });
  } else if (args[0] === 'ad' && args[1] === 'app' && args[2] === 'list') {
    const displayName = flag('--display-name');
    out(state.appRegistrations.filter((entry) => entry.displayName === displayName));
  } else if (args[0] === 'ad' && args[1] === 'app' && args[2] === 'create') {
    const displayName = flag('--display-name');
    const created = { id: nextId('app-object'), appId: nextId('client'), displayName };
    state.appRegistrations.push(created);
    save();
    out(created);
  } else if (args[0] === 'ad' && args[1] === 'sp' && args[2] === 'list') {
    const filter = flag('--filter') || '';
    const match = filter.match(/appId eq '([^']+)'/);
    const appId = match ? match[1] : '';
    out(state.servicePrincipals.filter((entry) => entry.appId === appId));
  } else if (args[0] === 'ad' && args[1] === 'sp' && args[2] === 'create') {
    const appId = flag('--id');
    const created = { id: nextId('principal'), appId };
    state.servicePrincipals.push(created);
    save();
    out(created);
  } else if (args[0] === 'ad' && args[1] === 'app' && args[2] === 'federated-credential' && args[3] === 'list') {
    const appObjectId = flag('--id');
    out(state.federatedCredentials[appObjectId] || []);
  } else if (args[0] === 'ad' && args[1] === 'app' && args[2] === 'federated-credential' && args[3] === 'create') {
    const appObjectId = flag('--id');
    const credential = JSON.parse(flag('--parameters'));
    state.federatedCredentials[appObjectId] = state.federatedCredentials[appObjectId] || [];
    state.federatedCredentials[appObjectId].push({ name: credential.name, issuer: credential.issuer, subject: credential.subject, audiences: credential.audiences });
    save();
    out(credential);
  } else if (args[0] === 'role' && args[1] === 'definition' && args[2] === 'list') {
    const name = flag('--name');
    const definition = state.roleDefinitions[name];
    out(definition ? [definition] : []);
  } else if (args[0] === 'role' && args[1] === 'definition' && args[2] === 'create') {
    const definition = JSON.parse(flag('--role-definition'));
    const stored = {
      id: '/subscriptions/' + state.account.subscriptionId + '/providers/Microsoft.Authorization/roleDefinitions/' + definition.Name,
      name: definition.Name,
      roleName: definition.Name,
      type: 'CustomRole',
      permissions: [{ actions: definition.Actions }],
      assignableScopes: definition.AssignableScopes,
    };
    state.roleDefinitions[definition.Name] = stored;
    save();
    out(stored);
  } else if (args[0] === 'role' && args[1] === 'assignment' && args[2] === 'list') {
    const principalId = flag('--assignee');
    out(state.roleAssignments[principalId] || []);
  } else if (args[0] === 'role' && args[1] === 'assignment' && args[2] === 'create') {
    const principalId = flag('--assignee-object-id');
    const roleDefinitionId = flag('--role');
    const scope = flag('--scope');
    const created = { id: nextId('assignment'), principalId, roleDefinitionId, scope };
    state.roleAssignments[principalId] = state.roleAssignments[principalId] || [];
    state.roleAssignments[principalId].push(created);
    save();
    out(created);
  } else {
    fail('Unsupported fake az command: ' + args.join(' '));
  }
} else if (tool === 'gh') {
  if (args[0] === 'secret' && args[1] === 'set') {
    const name = args[2];
    const environment = flag('--env');
    if (state.failSecretOnce) {
      state.failSecretOnce = false;
      save();
      fail('injected secret failure');
    }
    const value = readStdin().trim();
    state.environmentSecrets[environment] = state.environmentSecrets[environment] || [];
    if (!state.environmentSecrets[environment].includes(name)) state.environmentSecrets[environment].push(name);
    state.secretValues[environment] = state.secretValues[environment] || {};
    state.secretValues[environment][name] = value;
    save();
  } else if (args[0] === 'api') {
    const methodIndex = args.indexOf('--method');
    const method = methodIndex === -1 ? 'GET' : args[methodIndex + 1];
    const path = args.find((arg) => arg.startsWith('repos/') || arg.startsWith('users/'));
    if (path.startsWith('users/')) {
      out({ id: 4321, login: path.slice('users/'.length) });
    } else if (method === 'PUT' && path.includes('/environments/')) {
      const environment = decodeURIComponent(path.match(/\\/environments\\/([^/?]+)/)[1]);
      const body = JSON.parse(readStdin());
      const reviewers = Array.isArray(body.reviewers) ? body.reviewers : [];
      state.environments.push({ name: environment, protection_rules: reviewers.length ? [{ type: 'required_reviewers', reviewers }] : [], deployment_branch_policy: body.deployment_branch_policy || null });
      save();
      out({ name: environment });
    } else if (method === 'POST' && path.includes('/deployment-branch-policies')) {
      const environment = decodeURIComponent(path.match(/\\/environments\\/([^/]+)\\/deployment-branch-policies/)[1]);
      const body = JSON.parse(readStdin());
      state.branchPolicies[environment] = state.branchPolicies[environment] || [];
      state.branchPolicies[environment].push({ name: body.name, type: body.type });
      save();
      out(body);
    } else if (path.includes('/deployment-branch-policies')) {
      const environment = decodeURIComponent(path.match(/\\/environments\\/([^/]+)\\/deployment-branch-policies/)[1]);
      out([{ branch_policies: state.branchPolicies[environment] || [] }]);
    } else if (path.includes('/environments/') && path.includes('/secrets')) {
      const environment = decodeURIComponent(path.match(/\\/environments\\/([^/]+)\\/secrets/)[1]);
      const secrets = (state.environmentSecrets[environment] || []).map((name) => ({ name }));
      out([{ total_count: secrets.length, secrets }]);
    } else if (path.includes('/actions/secrets')) {
      const secrets = state.repositorySecrets.map((name) => ({ name }));
      out([{ total_count: secrets.length, secrets }]);
    } else if (path.includes('/environments')) {
      out([{ total_count: state.environments.length, environments: state.environments }]);
    } else {
      fail('Unsupported fake gh api path: ' + path);
    }
  } else {
    fail('Unsupported fake gh command: ' + args.join(' '));
  }
} else {
  fail('Unknown fake tool');
}
`;

function createFakeCli(initialState) {
  const dir = mkdtempSync(join(tmpdir(), 'onboarding-bin-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const scriptPath = join(dir, 'fake-cli.mjs');
  writeFileSync(scriptPath, FAKE_CLI_SOURCE);
  for (const tool of ['az', 'gh']) {
    const wrapper = join(bin, tool);
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexec node "${scriptPath}" ${tool} "$@"\n`,
    );
    chmodSync(wrapper, 0o755);
  }
  const statePath = join(dir, 'state.json');
  const state = {
    account: {
      id: TEST_SUBSCRIPTION,
      subscriptionId: TEST_SUBSCRIPTION,
      tenantId: TEST_TENANT,
      name: 'Test Subscription',
    },
    resourceGroup: null,
    staticWebApp: null,
    environments: [],
    branchPolicies: {},
    repositorySecrets: [],
    environmentSecrets: {},
    secretValues: {},
    appRegistrations: [],
    servicePrincipals: [],
    federatedCredentials: {},
    roleDefinitions: {},
    roleAssignments: {},
    counter: 0,
    failSecretOnce: false,
    ...initialState,
  };
  writeFileSync(statePath, JSON.stringify(state));
  return {
    dir,
    bin,
    statePath,
    callsPath: `${statePath}.calls`,
    readState: () => JSON.parse(readFileSync(statePath, 'utf8')),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function runSetup(workspaceDir, args, fake, targetArgs = ['--app', 'my-app']) {
  const result = spawnSync(
    'pnpm',
    [
      'run',
      'deployment:setup',
      '--',
      ...targetArgs,
      '--workspace-root',
      workspaceDir,
      ...args,
    ],
    {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${fake.bin}:${process.env.PATH}`,
        FAKE_ONBOARDING_STATE: fake.statePath,
      },
      timeout: 30000,
    },
  );
  let body = null;
  const jsonStart = result.stdout.indexOf('{');
  const jsonEnd = result.stdout.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd >= jsonStart) {
    try {
      body = JSON.parse(result.stdout.slice(jsonStart, jsonEnd + 1));
    } catch {
      body = null;
    }
  }
  return { result, body };
}

function setupCliTest(t, initialState) {
  const workspace = writeSyntheticWorkspace();
  const fake = createFakeCli(initialState);
  t.after(() => {
    fake.cleanup();
    rmSync(workspace, { recursive: true, force: true });
  });
  return { workspace, fake };
}

test('actual deployment:setup CLI dry-run is credential-free and creates no calls', (t) => {
  const { workspace, fake } = setupCliTest(t);
  const { result, body } = runSetup(workspace, [], fake);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(body.status, 'planned');
  assert.equal(body.mode, 'dry-run');
  assert.equal(body.plan.resources.staticWebApp.sku, 'Free');
  assert.equal(body.plan.resources.staticWebApp.name, 'my-app-static-web-app');
  assert.equal(body.plan.resources.resourceGroup.name, 'my-app-swa-rg');
  assert.equal(body.plan.bicep.template, '.biceps/main.bicep');
  assert.deepEqual(
    body.plan.environments.map((environment) => environment.name),
    ['my-app-cleanup', 'my-app-preview', 'my-app-production'],
  );
  assert.equal(body.plan.activation.deployTriggered, false);
  assert.equal(body.plan.sharedTokenRisk.required, true);
  assert.equal(existsSync(fake.callsPath), false);
});

test('actual deployment:setup CLI supports read-only what-if and explicit apply with safe idempotent rerun', (t) => {
  const { workspace, fake } = setupCliTest(t);
  const liveArgs = [
    '--subscription',
    TEST_SUBSCRIPTION,
    '--repository',
    TEST_REPOSITORY,
  ];
  const whatIf = runSetup(workspace, [...liveArgs, '--what-if'], fake);
  assert.equal(whatIf.result.status, 0, whatIf.result.stderr);
  assert.equal(whatIf.body.status, 'ready');
  assert.equal(whatIf.body.mode, 'what-if');
  assert.deepEqual(whatIf.body.whatIf, { changes: [] });
  const beforeApply = fake.readState();
  assert.equal(beforeApply.resourceGroup, null);
  assert.equal(beforeApply.appRegistrations.length, 0);

  const applyArgs = [...liveArgs, '--acknowledge-shared-token-risk', '--apply'];
  const applied = runSetup(workspace, applyArgs, fake);
  assert.equal(applied.result.status, 0, applied.result.stderr);
  assert.equal(applied.body.status, 'completed');
  assert.equal(applied.body.verification.valid, true);
  assert.equal(applied.body.verification.remainingActions, 0);
  assert.equal(applied.body.activation.deployTriggered, false);
  assert.equal(applied.body.activation.productionActivated, false);
  const state = fake.readState();
  assert.equal(state.resourceGroup.name, 'my-app-swa-rg');
  assert.equal(state.staticWebApp.skuName, 'Free');
  assert.equal(state.environments.length, 3);
  assert.equal(state.appRegistrations.length, 3);
  assert.equal(state.servicePrincipals.length, 3);
  assert.equal(Object.values(state.federatedCredentials).flat().length, 3);
  assert.equal(Object.keys(state.roleDefinitions).length, 3);
  assert.equal(Object.values(state.roleAssignments).flat().length, 3);
  assert.equal(Object.values(state.environmentSecrets).flat().length, 9);
  const secretClientId =
    state.secretValues['my-app-cleanup'].MY_APP_CLEANUP_AZURE_CLIENT_ID;
  assert.equal(
    applied.result.stdout.includes(secretClientId),
    false,
    'CLI output must not expose client/secret values',
  );

  const rerun = runSetup(workspace, applyArgs, fake);
  assert.equal(rerun.result.status, 0, rerun.result.stderr);
  assert.equal(rerun.body.status, 'completed');
  assert.equal(rerun.body.completed.length, 0);
  const rerunState = fake.readState();
  assert.equal(rerunState.appRegistrations.length, 3);
  assert.equal(rerunState.servicePrincipals.length, 3);
  assert.equal(Object.values(rerunState.federatedCredentials).flat().length, 3);
  assert.equal(Object.keys(rerunState.roleDefinitions).length, 3);
  assert.equal(Object.values(rerunState.roleAssignments).flat().length, 3);
  assert.equal(Object.values(rerunState.environmentSecrets).flat().length, 9);

  const calls = readFileSync(fake.callsPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const secretSetCalls = calls.filter(
    (call) =>
      call.tool === 'gh' && call.args[0] === 'secret' && call.args[1] === 'set',
  );
  assert.equal(secretSetCalls.length, 9);
});

test('actual deployment:setup CLI resumes after partial secret failure without duplicates and blocks conflicts', (t) => {
  const { workspace, fake } = setupCliTest(t, { failSecretOnce: true });
  const applyArgs = [
    '--subscription',
    TEST_SUBSCRIPTION,
    '--repository',
    TEST_REPOSITORY,
    '--acknowledge-shared-token-risk',
    '--apply',
  ];
  const failed = runSetup(workspace, applyArgs, fake);
  assert.equal(failed.result.status, 1);
  assert.equal(failed.body.status, 'failed');
  assert.equal(failed.body.failedAction.type, 'set_environment_secret');
  assert.match(failed.body.resumeCommand, /deployment:setup/);
  assert.equal(failed.body.resumeCommand.includes('secret'), false);
  assert.equal(fake.readState().appRegistrations.length, 1);
  assert.equal(
    fake.readState().environmentSecrets['my-app-cleanup']?.length ?? 0,
    0,
  );

  const resumed = runSetup(workspace, applyArgs, fake);
  assert.equal(resumed.result.status, 0, resumed.result.stderr);
  assert.equal(resumed.body.status, 'completed');
  const state = fake.readState();
  assert.equal(state.appRegistrations.length, 3);
  assert.equal(state.servicePrincipals.length, 3);
  assert.equal(Object.values(state.federatedCredentials).flat().length, 3);
  assert.equal(Object.values(state.roleAssignments).flat().length, 3);
  assert.equal(Object.values(state.environmentSecrets).flat().length, 9);

  const { workspace: conflictWorkspace, fake: conflictFake } = setupCliTest(t, {
    repositorySecrets: ['AZURE_CLIENT_ID'],
  });
  const conflict = runSetup(conflictWorkspace, applyArgs, conflictFake);
  assert.equal(conflict.result.status, 1);
  assert.equal(conflict.body.status, 'conflict');
  assert.match(conflict.body.conflicts.join(' '), /Repository-level secret/);
  const conflictState = conflictFake.readState();
  assert.equal(conflictState.resourceGroup, null);
  assert.equal(conflictState.environments.length, 0);
  assert.equal(conflictState.appRegistrations.length, 0);
});

test('actual deployment:setup CLI infrastructure bootstrap plans and applies environment preparation', (t) => {
  const workspace = writeSyntheticWorkspace((config) => {
    config.applications.pop();
  });
  const fake = createFakeCli();
  t.after(() => {
    fake.cleanup();
    rmSync(workspace, { recursive: true, force: true });
  });
  const infrastructure = ['--infrastructure'];
  const dryRun = runSetup(workspace, [], fake, infrastructure);
  assert.equal(dryRun.result.status, 0, dryRun.result.stderr);
  assert.equal(dryRun.body.status, 'planned');
  assert.equal(dryRun.body.plan.kind, 'infrastructure-bootstrap');
  assert.equal(existsSync(fake.callsPath), false);

  const applyArgs = [
    '--subscription',
    TEST_SUBSCRIPTION,
    '--repository',
    TEST_REPOSITORY,
    '--provisioning-reviewer',
    'owner-login',
    '--authorize-provider-permissions',
    '--apply',
  ];
  const apply = runSetup(workspace, applyArgs, fake, infrastructure);
  assert.equal(apply.result.status, 0, apply.result.stderr);
  assert.equal(apply.body.status, 'completed');
  assert.equal(apply.body.verification.valid, true);
  const state = fake.readState();
  assert.equal(state.resourceGroup, null);
  assert.equal(state.staticWebApp, null);
  assert.deepEqual(state.environments.map((env) => env.name).sort(), [
    'azure-provisioning',
    'azure-what-if',
  ]);
  const provisioningEnv = state.environments.find(
    (env) => env.name === 'azure-provisioning',
  );
  assert.deepEqual(provisioningEnv.protection_rules[0].reviewers, [
    { type: 'User', id: 4321 },
  ]);
  assert.equal(state.appRegistrations.length, 2);
  assert.equal(state.servicePrincipals.length, 2);
  assert.equal(Object.values(state.federatedCredentials).flat().length, 2);
  assert.equal(Object.keys(state.roleDefinitions).length, 6);
  assert.equal(Object.values(state.roleAssignments).flat().length, 6);
  assert.equal(Object.values(state.environmentSecrets).flat().length, 6);

  const rerun = runSetup(workspace, applyArgs, fake, infrastructure);
  assert.equal(rerun.result.status, 0, rerun.result.stderr);
  assert.equal(rerun.body.status, 'completed');
  assert.equal(rerun.body.completed.length, 0);
  assert.equal(Object.keys(fake.readState().roleDefinitions).length, 6);
});
