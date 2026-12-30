import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCiManifest } from '../ci/affected-manifest.mjs';

export function prContext(overrides = {}) {
  const base = {
    workflow_run: {
      id: 77,
      run_attempt: 1,
      conclusion: 'success',
      event: 'pull_request',
      head_sha: headSha,
      head_branch: 'feature-branch',
      pull_requests: [{ number: 42 }],
      head_repository: {
        full_name: 'peterjokumsen/peterjokumsen-nx-workspace',
      },
    },
    repository: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
  };
  return {
    ...base,
    ...overrides,
    workflow_run: { ...base.workflow_run, ...overrides.workflow_run },
  };
}

export function openPrState(overrides = {}) {
  return {
    number: 42,
    state: 'OPEN',
    base: { ref: 'main' },
    head: { sha: headSha },
    ...overrides,
  };
}

export function writeScenario(dir, manifest, context, prState) {
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest)}\n`);
  writeFileSync(join(dir, 'context.json'), `${JSON.stringify(context)}\n`);
  if (prState) {
    writeFileSync(join(dir, 'pr.json'), `${JSON.stringify(prState)}\n`);
  }
}

export function pushManifest(overrides = {}) {
  return createCiManifest({
    runId: 99,
    runAttempt: 1,
    event: 'push',
    sha: headSha,
    baseSha,
    headSha,
    ref: 'refs/heads/main',
    branch: 'main',
    affectedProjects: ['blog'],
    deployableProjects: ['blog'],
    infrastructureChanged: false,
    ...overrides,
  });
}

export function pushContext(overrides = {}) {
  return {
    workflow_run: {
      id: 99,
      run_attempt: 1,
      conclusion: 'success',
      event: 'push',
      head_sha: headSha,
      head_branch: 'main',
      head_repository: {
        full_name: 'peterjokumsen/peterjokumsen-nx-workspace',
      },
    },
    repository: { full_name: 'peterjokumsen/peterjokumsen-nx-workspace' },
    ...overrides,
  };
}

export const baseSha = '1'.repeat(40);
export const headSha = '2'.repeat(40);
const mergeSha = '3'.repeat(40);

export function prManifest(overrides = {}) {
  return createCiManifest({
    runId: 1234,
    runAttempt: 1,
    event: 'pull_request',
    sha: mergeSha,
    baseSha,
    headSha,
    ref: 'refs/pull/42/merge',
    branch: 'feature-branch',
    affectedProjects: ['blog', 'family-quest'],
    deployableProjects: ['blog', 'family-quest'],
    infrastructureChanged: false,
    pr: {
      number: 42,
      baseRef: 'main',
      headRef: 'feature-branch',
      baseSha,
      headSha,
    },
    ...overrides,
  });
}

export function closeEvent(overrides = {}) {
  const repository = 'peterjokumsen/peterjokumsen-nx-workspace';
  return {
    action: 'closed',
    repository: { full_name: repository },
    pull_request: {
      number: 42,
      state: 'closed',
      merged: false,
      base: { ref: 'main', repo: { full_name: repository } },
      head: { repo: { full_name: repository } },
    },
    ...overrides,
  };
}
