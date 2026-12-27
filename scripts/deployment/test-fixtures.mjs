import { createCiManifest } from '../ci/affected-manifest.mjs';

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
