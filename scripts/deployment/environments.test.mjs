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

test('environment requirements classify cleanup automatic and protected production', () => {
  const requirements = getEnvironmentRequirements(config);
  assert.equal(requirements.length, 10);
  for (const requirement of requirements) {
    if (requirement.operation === 'cleanup') {
      assert.equal(requirement.protection, 'automatic');
    }
    if (requirement.name === 'family-quest-production') {
      assert.equal(requirement.protection, 'protected');
    }
  }
});

test('validates actual environment existence and protection before execution', async () => {
  const requirements = getEnvironmentRequirements(config);
  const { fetchImpl, requests } = mockFetch(conditionEnv(requirements));
  const result = await validateGitHubEnvironments({ config, fetchImpl });
  assert.equal(result.validated, true);
  assert.equal(result.environments.length, 10);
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
    /Protected production environment 'family-quest-production' must retain required reviewer protection/,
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
