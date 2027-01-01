import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const script = join(workspaceRoot, 'scripts/ci/pages-publication.sh');
const workflow = readFileSync(
  join(workspaceRoot, '.github/workflows/ci-report.yml'),
  'utf8',
);

function createMock({ workflowRuns = [], jobs = {}, artifacts = [] }) {
  const root = mkdtempSync(join(tmpdir(), 'pages-publication-'));
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(root, 'latest-run.json'),
    JSON.stringify({ workflow_runs: workflowRuns }),
  );
  writeFileSync(
    join(root, 'artifacts.json'),
    JSON.stringify([{ artifacts: artifacts }]),
  );
  for (const [attempt, attemptJobs] of Object.entries(jobs)) {
    writeFileSync(
      join(root, `jobs-${attempt}.json`),
      JSON.stringify({ jobs: attemptJobs }),
    );
  }
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" != "api" ]]; then
  echo "unexpected gh command: $*" >&2
  exit 1
fi
url=""
for arg in "$@"; do
  if [[ "$arg" == repos/* ]]; then
    url="$arg"
  fi
done
if [[ -z "$url" ]]; then
  echo "missing api url: $*" >&2
  exit 1
fi
if [[ "$url" == *"/actions/workflows/"*"/runs?"* ]]; then
  cat "$MOCK_DIR/latest-run.json"
  exit 0
fi
if [[ "$url" == *"/artifacts?per_page=100" ]]; then
  if [[ -n "\${MOCK_ARTIFACT_DELAY:-}" ]]; then
    count_file="$MOCK_DIR/artifact-calls"
    count=0
    if [[ -f "$count_file" ]]; then
      count="$(cat "$count_file")"
    fi
    count=$((count + 1))
    printf '%s' "$count" >"$count_file"
    if (( count <= MOCK_ARTIFACT_DELAY )); then
      echo '[{"artifacts":[]}]'
      exit 0
    fi
  fi
  cat "$MOCK_DIR/artifacts.json"
  exit 0
fi
if [[ "$url" =~ /actions/runs/([0-9]+)/attempts/([0-9]+)/jobs ]]; then
  attempt="\${BASH_REMATCH[2]}"
  file="$MOCK_DIR/jobs-\${attempt}.json"
  if [[ -f "$file" ]]; then
    cat "$file"
  else
    echo '{"jobs":[]}'
  fi
  exit 0
fi
echo "unexpected gh api url: $url" >&2
exit 1
`,
    { mode: 0o755 },
  );
  return root;
}

function pageArtifact({
  id,
  name,
  size,
  createdAt,
  expired = false,
  runId = 500,
}) {
  return {
    id,
    name,
    expired,
    size_in_bytes: size,
    created_at: createdAt,
    workflow_run: { id: runId },
  };
}

function baseEnv(root, extra = {}) {
  return {
    ...process.env,
    PATH: `${join(root, 'bin')}:${process.env.PATH}`,
    MOCK_DIR: root,
    PAGES_ARTIFACT_POLL_INTERVAL: '0',
    ...extra,
  };
}

function runGuard({
  latestRunId,
  latestRunAttempt,
  sourceRunId,
  sourceRunAttempt,
}) {
  const root = createMock({
    workflowRuns:
      latestRunId == null
        ? []
        : [
            {
              id: latestRunId,
              run_attempt: latestRunAttempt,
            },
          ],
  });
  const output = join(root, 'github-output.txt');
  writeFileSync(output, '');
  execFileSync(
    'bash',
    [
      script,
      'guard',
      'peterjokumsen/peterjokumsen-nx-workspace',
      String(sourceRunId),
      String(sourceRunAttempt),
      'ci-all.yml',
      output,
    ],
    { env: baseEnv(root), stdio: 'pipe' },
  );
  return readFileSync(output, 'utf8');
}

function runArtifactResolver({
  root,
  runId = 500,
  currentAttempt = 2,
  expectedId = '',
  expectedName = '',
  extraEnv = {},
}) {
  const output = join(root, 'artifact-output.txt');
  writeFileSync(output, '');
  const result = spawnSync(
    'bash',
    [
      script,
      'resolve-artifact',
      'peterjokumsen/peterjokumsen-nx-workspace',
      String(runId),
      String(currentAttempt),
      'Publish CI report to GitHub Pages',
      expectedId,
      expectedName,
      output,
    ],
    {
      env: baseEnv(root, extraEnv),
      encoding: 'utf8',
    },
  );
  return { result, output: readFileSync(output, 'utf8') };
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

test('fails closed when no successful trusted main run exists', () => {
  assert.throws(
    () =>
      runGuard({
        latestRunId: null,
        latestRunAttempt: null,
        sourceRunId: 100,
        sourceRunAttempt: 1,
      }),
    /Command failed/,
  );
});

test('waits within bounds for delayed artifact visibility and binds exact identity', () => {
  const root = createMock({
    artifacts: [
      {
        id: 900,
        name: 'github-pages-1',
        expired: false,
        size_in_bytes: 100,
        created_at: '2026-01-01T10:05:00Z',
        workflow_run: { id: 500 },
      },
      {
        id: 901,
        name: 'github-pages-2',
        expired: false,
        size_in_bytes: 123,
        created_at: '2026-01-01T11:05:00Z',
        workflow_run: { id: 500 },
      },
    ],
  });
  const { result, output } = runArtifactResolver({
    root,
    expectedId: '901',
    expectedName: 'github-pages-2',
    extraEnv: {
      PAGES_ARTIFACT_POLL_ATTEMPTS: '4',
      MOCK_ARTIFACT_DELAY: '2',
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(output, /pages_artifact_id=901/);
  assert.match(output, /pages_artifact_name=github-pages-2/);
  assert.match(output, /pages_artifact_size_bytes=123/);
  assert.equal(readFileSync(join(root, 'artifact-calls'), 'utf8'), '3');
});

test('fails closed after bounded delayed-visibility attempts', () => {
  const root = createMock({
    artifacts: [
      pageArtifact({
        id: 901,
        name: 'github-pages-2',
        size: 123,
        createdAt: '2026-01-01T11:05:00Z',
      }),
    ],
  });
  const { result, output } = runArtifactResolver({
    root,
    expectedId: '901',
    expectedName: 'github-pages-2',
    extraEnv: {
      PAGES_ARTIFACT_POLL_ATTEMPTS: '3',
      MOCK_ARTIFACT_DELAY: '5',
    },
  });
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(output, /pages_artifact_id=/);
  assert.equal(readFileSync(join(root, 'artifact-calls'), 'utf8'), '3');
});

test('deploy-only retry resolves the latest successful publish attempt artifact', () => {
  const root = createMock({
    jobs: {
      2: [
        {
          name: 'Deploy CI report to GitHub Pages',
          conclusion: 'failure',
          run_attempt: 2,
          started_at: '2026-01-01T11:00:00Z',
          completed_at: '2026-01-01T11:01:00Z',
        },
      ],
      1: [
        {
          name: 'Publish CI report to GitHub Pages',
          conclusion: 'success',
          run_attempt: 1,
          started_at: '2026-01-01T10:00:00Z',
          completed_at: '2026-01-01T10:10:00Z',
        },
      ],
    },
    artifacts: [
      {
        id: 800,
        name: 'github-pages-1',
        expired: false,
        size_in_bytes: 456,
        created_at: '2026-01-01T10:05:00Z',
        workflow_run: { id: 500 },
      },
      {
        id: 799,
        name: 'github-pages-0',
        expired: false,
        size_in_bytes: 100,
        created_at: '2026-01-01T09:05:00Z',
        workflow_run: { id: 500 },
      },
    ],
  });
  const { result, output } = runArtifactResolver({
    root,
    extraEnv: { MOCK_ARTIFACT_DELAY: '1' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(output, /pages_artifact_id=800/);
  assert.match(output, /pages_artifact_name=github-pages-1/);
});

test('full workflow rerun selects the new attempt artifact instead of the old artifact', () => {
  const root = createMock({
    artifacts: [
      {
        id: 800,
        name: 'github-pages-1',
        expired: false,
        size_in_bytes: 456,
        created_at: '2026-01-01T10:05:00Z',
        workflow_run: { id: 500 },
      },
      {
        id: 802,
        name: 'github-pages-2',
        expired: false,
        size_in_bytes: 789,
        created_at: '2026-01-01T11:05:00Z',
        workflow_run: { id: 500 },
      },
    ],
  });
  const { result, output } = runArtifactResolver({
    root,
    expectedId: '802',
    expectedName: 'github-pages-2',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(output, /pages_artifact_id=802/);
  assert.match(output, /pages_artifact_name=github-pages-2/);
});

test('fails closed on ambiguous publish windows, expired artifacts or missing publish job', () => {
  const ambiguous = createMock({
    jobs: {
      1: [
        {
          name: 'Publish CI report to GitHub Pages',
          conclusion: 'success',
          run_attempt: 1,
          started_at: '2026-01-01T10:00:00Z',
          completed_at: '2026-01-01T10:10:00Z',
        },
      ],
    },
    artifacts: [
      {
        id: 800,
        name: 'github-pages-1',
        expired: false,
        size_in_bytes: 1,
        created_at: '2026-01-01T10:05:00Z',
        workflow_run: { id: 500 },
      },
      {
        id: 801,
        name: 'github-pages-1',
        expired: false,
        size_in_bytes: 1,
        created_at: '2026-01-01T10:06:00Z',
        workflow_run: { id: 500 },
      },
    ],
  });
  assert.notEqual(
    runArtifactResolver({
      root: ambiguous,
      currentAttempt: 1,
      extraEnv: { PAGES_ARTIFACT_POLL_ATTEMPTS: '1' },
    }).result.status,
    0,
  );

  const expired = createMock({
    artifacts: [
      {
        id: 901,
        name: 'github-pages-2',
        expired: true,
        size_in_bytes: 10,
        created_at: '2026-01-01T11:05:00Z',
        workflow_run: { id: 500 },
      },
      {
        id: 902,
        name: 'github-pages-2',
        expired: false,
        size_in_bytes: 10,
        created_at: '2026-01-01T11:05:00Z',
        workflow_run: { id: 999 },
      },
    ],
  });
  assert.notEqual(
    runArtifactResolver({
      root: expired,
      expectedId: '902',
      expectedName: 'github-pages-2',
      extraEnv: { PAGES_ARTIFACT_POLL_ATTEMPTS: '2' },
    }).result.status,
    0,
  );

  const missing = createMock({ artifacts: [] });
  assert.notEqual(
    runArtifactResolver({
      root: missing,
      extraEnv: { PAGES_ARTIFACT_POLL_ATTEMPTS: '2' },
    }).result.status,
    0,
  );
});

test('trusted publication concurrency uses queue max with PR isolation', () => {
  const concurrency = workflow.match(
    /^concurrency:\n([\s\S]*?)^permissions:/m,
  )?.[1];
  assert.ok(concurrency, 'workflow-level concurrency block required');
  assert.match(concurrency, /cancel-in-progress: false/);
  assert.match(concurrency, /queue: max/);
  assert.match(concurrency, /'ci-report-pages-main'\) \|\|/);
  assert.match(concurrency, /github\.event\.workflow_run\.event == 'push'/);
  assert.match(
    concurrency,
    /github\.event\.workflow_run\.head_branch == 'main'/,
  );
  assert.match(
    concurrency,
    /github\.event\.workflow_run\.conclusion == 'success'/,
  );
  assert.match(
    concurrency,
    /format\('ci-report-\{0\}', github\.event\.workflow_run\.id \|\| github\.run_id\)/,
  );
  assert.equal((workflow.match(/^concurrency:/gm) ?? []).length, 1);
});

test('older queued run cannot displace a newer publication', () => {
  const olderQueued = runGuard({
    latestRunId: 202,
    latestRunAttempt: 1,
    sourceRunId: 201,
    sourceRunAttempt: 1,
  });
  assert.match(olderQueued, /skip_publication=true/);
  const newerPublication = runGuard({
    latestRunId: 202,
    latestRunAttempt: 1,
    sourceRunId: 202,
    sourceRunAttempt: 1,
  });
  assert.match(newerPublication, /skip_publication=false/);
});
