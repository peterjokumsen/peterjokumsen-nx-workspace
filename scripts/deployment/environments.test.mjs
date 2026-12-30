import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { getEnvironmentRequirements, loadDeploymentConfig } from './config.mjs';
import { validateGitHubEnvironments } from './environments.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const config = loadDeploymentConfig(workspaceRoot);

function conditionEnv(requirements) {
  return requirements.map((requirement) => ({
    name: requirement.name,
    protection_rules:
      requirement.protection === 'protected'
        ? [{ type: 'required_reviewers', reviewers: [{ type: 'User' }] }]
        : [],
    deployment_branch_policy: null,
  }));
}

function mockFetch(environments, { status = 200, branchPolicies = {} } = {}) {
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    if (status !== 200) {
      return { ok: false, status, json: async () => ({}) };
    }
    if (url.includes('/deployment-branch-policies')) {
      const name = decodeURIComponent(
        url.match(/environments\/([^/]+)\/deployment-branch-policies/)[1],
      );
      return {
        ok: true,
        status: 200,
        json: async () => ({ branch_policies: branchPolicies[name] ?? [] }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        total_count: environments.length,
        environments,
      }),
    };
  };
  return { fetchImpl, requests };
}

test('environment requirements classify cleanup/what-if automatic and protected production/provisioning', () => {
  const requirements = getEnvironmentRequirements(config);
  assert.equal(requirements.length, 12);
  for (const requirement of requirements) {
    if (
      requirement.operation === 'cleanup' ||
      requirement.operation === 'what-if'
    ) {
      assert.equal(requirement.protection, 'automatic');
    }
    if (
      requirement.name === 'family-quest-production' ||
      requirement.name === 'azure-provisioning'
    ) {
      assert.equal(requirement.protection, 'protected');
    }
  }
  assert.ok(
    requirements.some(
      (requirement) =>
        requirement.name === 'azure-what-if' &&
        requirement.app === 'infrastructure',
    ),
  );
  assert.ok(
    requirements.some(
      (requirement) =>
        requirement.name === 'azure-provisioning' &&
        requirement.app === 'infrastructure',
    ),
  );
});

test('validates actual environment existence and protection before execution', async () => {
  const requirements = getEnvironmentRequirements(config);
  const { fetchImpl, requests } = mockFetch(conditionEnv(requirements));
  const result = await validateGitHubEnvironments({ config, fetchImpl });
  assert.equal(result.validated, true);
  assert.equal(result.environments.length, 12);
  assert.match(
    requests[0],
    /\/repos\/peterjokumsen\/peterjokumsen-nx-workspace\/environments/,
  );
});

test('fails closed when required environments are missing instead of implicit creation', async () => {
  const requirements = getEnvironmentRequirements(config);
  const environments = conditionEnv(requirements).filter(
    (env) => env.name !== 'blog-preview',
  );
  const { fetchImpl } = mockFetch(environments);
  await assert.rejects(
    validateGitHubEnvironments({ config, fetchImpl }),
    /GitHub Environment 'blog-preview' is not configured.*Settings > Environments/,
  );
});

test('fails closed on unprotected required production or protection on cleanup', async () => {
  const requirements = getEnvironmentRequirements(config);

  const unprotected = conditionEnv(requirements).map((env) =>
    env.name === 'family-quest-production'
      ? { ...env, protection_rules: [] }
      : env,
  );
  await assert.rejects(
    validateGitHubEnvironments({
      config,
      fetchImpl: mockFetch(unprotected).fetchImpl,
    }),
    /Protected environment 'family-quest-production' must retain required reviewer protection/,
  );

  const protectedCleanup = conditionEnv(requirements).map((env) =>
    env.name === 'blog-cleanup'
      ? {
          ...env,
          protection_rules: [
            { type: 'required_reviewers', reviewers: [{ type: 'User' }] },
          ],
        }
      : env,
  );
  await assert.rejects(
    validateGitHubEnvironments({
      config,
      fetchImpl: mockFetch(protectedCleanup).fetchImpl,
    }),
    /Cleanup environment 'blog-cleanup' must execute automatically/,
  );

  const delayedCleanup = conditionEnv(requirements).map((env) =>
    env.name === 'bullet-journal-cleanup'
      ? { ...env, protection_rules: [{ type: 'wait_timer', wait_timer: 10 }] }
      : env,
  );
  await assert.rejects(
    validateGitHubEnvironments({
      config,
      fetchImpl: mockFetch(delayedCleanup).fetchImpl,
    }),
    /Cleanup environment 'bullet-journal-cleanup' must execute automatically.*wait timer/,
  );

  const protectedWhatIf = conditionEnv(requirements).map((env) =>
    env.name === 'azure-what-if'
      ? {
          ...env,
          protection_rules: [
            { type: 'required_reviewers', reviewers: [{ type: 'User' }] },
          ],
        }
      : env,
  );
  await assert.rejects(
    validateGitHubEnvironments({
      config,
      fetchImpl: mockFetch(protectedWhatIf).fetchImpl,
    }),
    /Automatic environment 'azure-what-if' must execute automatically/,
  );

  const unprotectedProvisioning = conditionEnv(requirements).map((env) =>
    env.name === 'azure-provisioning' ? { ...env, protection_rules: [] } : env,
  );
  await assert.rejects(
    validateGitHubEnvironments({
      config,
      fetchImpl: mockFetch(unprotectedProvisioning).fetchImpl,
    }),
    /Protected environment 'azure-provisioning' must retain required reviewer protection/,
  );
});

test('allows owner production approvals but validates custom branch policies', async () => {
  const requirements = getEnvironmentRequirements(config);
  const environments = conditionEnv(requirements).map((env) =>
    env.name === 'blog-production'
      ? {
          ...env,
          protection_rules: [
            { type: 'required_reviewers', reviewers: [{ type: 'User' }] },
          ],
          deployment_branch_policy: { custom_branch_policies: true },
        }
      : env,
  );
  const allowed = await validateGitHubEnvironments({
    config,
    fetchImpl: mockFetch(environments, {
      branchPolicies: { 'blog-production': [{ name: 'main' }] },
    }).fetchImpl,
  });
  assert.equal(
    allowed.environments.find((env) => env.name === 'blog-production')
      .approvalRequired,
    true,
  );

  await assert.rejects(
    validateGitHubEnvironments({
      config,
      fetchImpl: mockFetch(environments, {
        branchPolicies: { 'blog-production': [{ name: 'release/*' }] },
      }).fetchImpl,
    }),
    /blog-production.*do not allow 'main'/,
  );
});

test('provider and authorization API failures are not misclassified as missing configuration', async () => {
  await assert.rejects(
    validateGitHubEnvironments({
      config,
      fetchImpl: mockFetch([], { status: 403 }).fetchImpl,
    }),
    /HTTP 403; refusing deployment/,
  );
  await assert.rejects(
    validateGitHubEnvironments({
      config,
      fetchImpl: async () => {
        throw new Error('network down');
      },
    }),
    /GitHub Environments API request failed: network down/,
  );
});

test('preflight rejects malformed environment payloads instead of assuming absence or safety', async () => {
  const requirements = getEnvironmentRequirements(config);
  const malformed = {
    ...conditionEnv(requirements)[0],
    protection_rules: 'not-an-array',
  };
  const environmentList = conditionEnv(requirements).map((environment) =>
    environment.name === malformed.name ? malformed : environment,
  );
  const { fetchImpl } = mockFetch(environmentList);
  await assert.rejects(
    validateGitHubEnvironments({ config, fetchImpl }),
    /malformed protection rules/,
  );

  const missingList = await fetchImpl(
    'https://api.github.com/repos/peterjokumsen/peterjokumsen-nx-workspace/environments',
  );
  assert.equal(missingList.ok, true);
  await assert.rejects(
    validateGitHubEnvironments({
      config,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
      }),
    }),
    /missing the environments list/,
  );
});

test('preflight sends authentication when a token is supplied and fails closed without one on 401', async () => {
  const requirements = getEnvironmentRequirements(config);
  let authorization = null;
  const fetchImpl = async (url, options) => {
    authorization = options.headers.Authorization ?? authorization;
    return mockFetch(conditionEnv(requirements)).fetchImpl(url, options);
  };
  const result = await validateGitHubEnvironments({
    config,
    fetchImpl,
    token: 'test-token',
  });
  assert.equal(result.validated, true);
  assert.equal(authorization, 'Bearer test-token');

  await assert.rejects(
    validateGitHubEnvironments({
      config,
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        json: async () => ({}),
      }),
    }),
    /HTTP 401; refusing deployment/,
  );
});
