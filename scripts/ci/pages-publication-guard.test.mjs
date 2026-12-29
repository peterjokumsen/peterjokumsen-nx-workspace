import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { jobBlock } from './workflow-fixtures.mjs';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const workflow = readFileSync(
  join(workspaceRoot, '.github/workflows/ci-report.yml'),
  'utf8',
);
const publish = jobBlock(workflow, 'publish');
const guardScript = publish
  .match(/run: \|\n((?: {10}.*\n)+)/)?.[1]
  ?.replace(/^ {10}/gm, '');

assert.ok(guardScript, 'publication guard script must be extractable');

function runGuard({
  latestRunId,
  latestRunAttempt,
  sourceRunId,
  sourceRunAttempt,
}) {
  const root = mkdtempSync(join(tmpdir(), 'pages-guard-'));
  const bin = join(root, 'bin');
  const output = join(root, 'github-output.txt');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env bash\nprintf '%s' '{"id":${latestRunId},"attempt":${latestRunAttempt}}'\n`,
    { mode: 0o755 },
  );
  writeFileSync(output, '');
  try {
    execFileSync('bash', ['-euo', 'pipefail', '-c', guardScript], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GH_TOKEN: 'test-token',
        SOURCE_RUN_ID: String(sourceRunId),
        SOURCE_RUN_ATTEMPT: String(sourceRunAttempt),
        REPOSITORY: 'peterjokumsen/peterjokumsen-nx-workspace',
        GITHUB_OUTPUT: output,
      },
      stdio: 'pipe',
    });
  } finally {
    // Keep output readable even if the script exits non-zero.
  }
  return readFileSync(output, 'utf8');
}

test('publishes when the source run and attempt are the latest trusted main run', () => {
  const output = runGuard({
    latestRunId: 100,
    latestRunAttempt: 2,
    sourceRunId: 100,
    sourceRunAttempt: 2,
  });
  assert.match(output, /skip_publication=false/);
});

test('skips publication for an earlier attempt of the same run', () => {
  const output = runGuard({
    latestRunId: 100,
    latestRunAttempt: 2,
    sourceRunId: 100,
    sourceRunAttempt: 1,
  });
  assert.match(output, /skip_publication=true/);
});

test('skips publication for an older run', () => {
  const output = runGuard({
    latestRunId: 101,
    latestRunAttempt: 1,
    sourceRunId: 100,
    sourceRunAttempt: 1,
  });
  assert.match(output, /skip_publication=true/);
});

test('skips publication for a delayed rerun of an older attempt', () => {
  const output = runGuard({
    latestRunId: 101,
    latestRunAttempt: 3,
    sourceRunId: 100,
    sourceRunAttempt: 3,
  });
  assert.match(output, /skip_publication=true/);
});
