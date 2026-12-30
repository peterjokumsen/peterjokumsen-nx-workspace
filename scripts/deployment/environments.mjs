import { EXPECTED_REPOSITORY } from '../ci/affected-manifest.mjs';
import { getEnvironmentRequirements } from './config.mjs';

const API_VERSION = '2022-11-28';
const USER_AGENT = 'peterjokumsen-nx-workspace-cd-preflight';

function buildHeaders(token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': API_VERSION,
    'User-Agent': USER_AGENT,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchJson({ fetchImpl, url, token }) {
  let response;
  try {
    response = await fetchImpl(url, { headers: buildHeaders(token) });
  } catch (error) {
    throw new Error(
      `GitHub Environments API request failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `GitHub Environments API returned HTTP ${response.status}; refusing deployment without verified environment configuration.`,
    );
  }
  try {
    return await response.json();
  } catch (error) {
    throw new Error(
      `GitHub Environments API returned invalid JSON: ${error instanceof Error ? error.message : String(error)}; refusing deployment.`,
    );
  }
}

async function listRepositoryEnvironments({ fetchImpl, apiBase, token }) {
  const environments = [];
  let page = 1;
  while (page <= 10) {
    const url = `${apiBase}/repos/${EXPECTED_REPOSITORY}/environments?per_page=100&page=${page}`;
    const payload = await fetchJson({ fetchImpl, url, token });
    if (!Array.isArray(payload?.environments)) {
      throw new TypeError(
        'GitHub Environments API response is missing the environments list; refusing deployment.',
      );
    }
    const batch = payload.environments;
    for (const environment of batch) {
      if (
        !environment ||
        typeof environment !== 'object' ||
        typeof environment.name !== 'string' ||
        environment.name.length === 0
      ) {
        throw new Error(
          'GitHub Environments API returned a malformed environment entry; refusing deployment.',
        );
      }
    }
    environments.push(...batch);
    const total = Number(payload.total_count ?? environments.length);
    if (!Number.isFinite(total) || total < 0) {
      throw new Error(
        'GitHub Environments API returned an invalid total_count; refusing deployment.',
      );
    }
    if (batch.length === 0 || environments.length >= total) {
      return environments;
    }
    page += 1;
  }
  throw new Error('GitHub Environments API pagination limit exceeded.');
}

function protectionRules(environment) {
  const rules = environment.protection_rules ?? [];
  if (!Array.isArray(rules)) {
    throw new TypeError(
      `GitHub Environment '${environment.name}' has malformed protection rules; refusing deployment.`,
    );
  }
  return rules;
}

function findRule(environment, type) {
  return protectionRules(environment).find((rule) => rule?.type === type);
}

function countReviewers(environment) {
  const rule = findRule(environment, 'required_reviewers');
  if (!rule) {
    return 0;
  }
  if (!Array.isArray(rule.reviewers)) {
    throw new TypeError(
      `GitHub Environment '${environment.name}' has malformed required reviewer configuration; refusing deployment.`,
    );
  }
  return rule.reviewers.length;
}

function waitTimerMinutes(environment) {
  const rule = findRule(environment, 'wait_timer');
  if (!rule) {
    return 0;
  }
  const raw = rule.wait_timer ?? rule.waitTimer ?? 0;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(
      `GitHub Environment '${environment.name}' has an invalid wait timer; refusing deployment.`,
    );
  }
  return value;
}

function matchesBranchPattern(pattern, branch = 'main') {
  if (pattern === branch || pattern === '*') {
    return true;
  }
  if (typeof pattern !== 'string' || !pattern.includes('*')) {
    return false;
  }
  const escaped = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`))
    .join('.*');
  return new RegExp(`^${escaped}$`).test(branch);
}

async function validateBranchPolicy({
  environment,
  fetchImpl,
  apiBase,
  token,
}) {
  const policy = environment.deployment_branch_policy;
  if (policy !== null && policy !== undefined && typeof policy !== 'object') {
    throw new Error(
      `GitHub Environment '${environment.name}' has a malformed deployment branch policy; refusing deployment.`,
    );
  }
  if (!policy?.custom_branch_policies) {
    return;
  }
  const url = `${apiBase}/repos/${EXPECTED_REPOSITORY}/environments/${encodeURIComponent(environment.name)}/deployment-branch-policies?per_page=100`;
  const payload = await fetchJson({ fetchImpl, url, token });
  if (!Array.isArray(payload?.branch_policies)) {
    throw new TypeError(
      `GitHub Environment '${environment.name}' returned a malformed branch policy list; refusing deployment.`,
    );
  }
  const branches = payload.branch_policies;
  if (!branches.some((entry) => matchesBranchPattern(entry?.name))) {
    throw new Error(
      `GitHub Environment '${environment.name}' custom deployment branch policies do not allow 'main'.`,
    );
  }
}

function collectProtectionErrors(requirement, environment) {
  const errors = [];
  const reviewers = countReviewers(environment);
  const waitTimer = waitTimerMinutes(environment);
  if (requirement.protection === 'automatic' && reviewers > 0) {
    const label =
      requirement.operation === 'cleanup'
        ? 'Cleanup environment'
        : 'Automatic environment';
    errors.push(
      `${label} '${requirement.name}' must execute automatically; remove required reviewers so automatic jobs are not stranded.`,
    );
  }
  if (requirement.protection === 'automatic' && waitTimer > 0) {
    const label =
      requirement.operation === 'cleanup'
        ? 'Cleanup environment'
        : 'Automatic environment';
    errors.push(
      `${label} '${requirement.name}' must execute automatically; remove the wait timer.`,
    );
  }
  if (requirement.protection === 'protected' && reviewers === 0) {
    errors.push(
      `Protected environment '${requirement.name}' must retain required reviewer protection.`,
    );
  }
  return errors;
}

function missingEnvironmentError(name) {
  return `GitHub Environment '${name}' is not configured in '${EXPECTED_REPOSITORY}'; create it in repository Settings > Environments before CD runs so jobs cannot implicitly create an unprotected environment.`;
}

// Validates the actual repository environments before any credential-bearing
// job can be scheduled. Registry mappings alone never prove existence or
// protection, and GitHub implicitly creates missing environments unprotected.
export async function validateGitHubEnvironments({
  config,
  fetchImpl = globalThis.fetch,
  apiBase = 'https://api.github.com',
  token,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new TypeError(
      'A fetch implementation is required to validate environments.',
    );
  }
  const requirements = getEnvironmentRequirements(config);
  const environments = await listRepositoryEnvironments({
    fetchImpl,
    apiBase,
    token,
  });
  const byName = new Map(
    environments.map((environment) => [environment.name, environment]),
  );
  const errors = [];
  const verified = [];
  for (const requirement of requirements) {
    const environment = byName.get(requirement.name);
    if (!environment) {
      errors.push(missingEnvironmentError(requirement.name));
      continue;
    }
    try {
      errors.push(...collectProtectionErrors(requirement, environment));
      await validateBranchPolicy({ environment, fetchImpl, apiBase, token });
      verified.push({
        name: requirement.name,
        app: requirement.app,
        operation: requirement.operation,
        protection: requirement.protection,
        approvalRequired: countReviewers(environment) > 0,
        waitTimerMinutes: waitTimerMinutes(environment),
      });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (errors.length > 0) {
    throw new Error(errors.join(' '));
  }
  return {
    validated: true,
    repository: EXPECTED_REPOSITORY,
    environments: verified,
  };
}
