import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const contractRoot = join(workspaceRoot, 'schemas/sonar-local/v1');
const evaluator = join(
  workspaceRoot,
  'scripts/sonar/fixtures/sonar-scan-v1.0.1/sonar_result.py',
);
const fixturesRoot = join(
  workspaceRoot,
  'scripts/sonar/fixtures/sonar-scan-v1.0.1',
);
const resultsFixtures = join(workspaceRoot, 'scripts/sonar/fixtures/results');
const hasPython =
  spawnSync('python3', ['--version'], { encoding: 'utf8' }).status === 0;

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function listFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFiles(fullPath));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

function evaluate(resultPath, runnerExitCode) {
  const evaluated = spawnSync(
    'python3',
    [
      evaluator,
      '--result',
      relative(workspaceRoot, resultPath),
      '--repo-root',
      workspaceRoot,
      '--runner-exit-code',
      String(runnerExitCode),
    ],
    { cwd: workspaceRoot, encoding: 'utf8' },
  );
  assert.equal(evaluated.error, undefined, evaluated.error?.message);
  return { report: JSON.parse(evaluated.stdout), status: evaluated.status };
}

function assertFixtureOutcome(file, path, expected, index = {}) {
  const data = JSON.parse(readFileSync(path, 'utf8'));
  const { report, status } = evaluate(path, data.exitCode);
  assert.equal(report.classification, expected.classification, file);
  assert.equal(report.exitCode, expected.exitCode, file);
  assert.equal(status, expected.exitCode, file);
  if (index.advisory !== undefined) {
    assert.equal(report.advisory, index.advisory, file);
    assert.equal(report.authoritative, false, file);
  }
}

test('vendored canonical contract files match the tagged ci-reporting v0.7.0 SHA256SUMS', () => {
  const sums = readFileSync(join(contractRoot, 'SHA256SUMS'), 'utf8')
    .trim()
    .split('\n');
  const expected = new Map();
  for (const line of sums) {
    const [digest, path] = line.split('  ');
    expected.set(path, digest);
  }
  const files = listFiles(contractRoot)
    .map((path) => relative(contractRoot, path).split('\\').join('/'))
    .filter((path) => path !== 'SHA256SUMS')
    .sort();
  assert.deepEqual(files, [...expected.keys()].sort());
  for (const path of files) {
    const digest = sha256(readFileSync(join(contractRoot, path)));
    assert.equal(digest, expected.get(path), path);
  }
  assert.equal(
    sha256(readFileSync(join(contractRoot, 'result.schema.json'))),
    '6eb3077a184098e0c6155ca8b6e12188e979164142269e1774a08dfa373d5294',
  );
});

test('vendored agent-skills sonar-scan/v1.0.1 evaluator matches the exact release digest', () => {
  assert.equal(
    sha256(readFileSync(evaluator)),
    '1f7d58cccf163fc15c4e8118faaffb9a96b2ca8fd101c0f69b7c1e3d5281087f',
  );
});

test(
  'canonical contract fixtures and consumer fixtures validate with the released evaluator',
  { skip: hasPython ? false : 'python3 is unavailable' },
  () => {
    const compatibility = JSON.parse(
      readFileSync(join(contractRoot, 'fixtures/compatibility.json'), 'utf8'),
    );
    for (const item of compatibility.cases) {
      const path = join(contractRoot, 'fixtures', item.file);
      const data = JSON.parse(readFileSync(path, 'utf8'));
      const { report, status } = evaluate(path, data.exitCode);
      if (item.valid && item.runtimeValid) {
        assert.notEqual(report.classification, 'invalid', item.file);
        assert.equal(status, report.exitCode, item.file);
      } else {
        assert.equal(report.classification, 'invalid', item.file);
        assert.equal(status, 1, item.file);
      }
    }
    const consumerExpected = new Map([
      ['mixed-python-go-javascript-preflight.json', ['preflight-ready', 0]],
      ['multi-project-same-language-preflight.json', ['preflight-ready', 0]],
      ['python-typescript-preflight.json', ['preflight-ready', 0]],
      ['submit-gate-failed.json', ['gate-failed', 4]],
    ]);
    for (const [file, [classification, exitCode]] of consumerExpected) {
      assertFixtureOutcome(file, join(fixturesRoot, 'consumer', file), {
        classification,
        exitCode,
      });
    }
  },
);

test(
  'credential-free result fixtures cover blocked, unavailable, incomplete, duplicate and malformed evidence',
  { skip: hasPython ? false : 'python3 is unavailable' },
  () => {
    const expected = new Map([
      ['blocked-plan-isolation.json', ['blocked', 2]],
      ['failure-incomplete-coverage.json', ['incomplete-coverage', 3]],
      ['invalid-duplicate-finding.json', ['invalid', 1]],
      ['invalid-duplicate-report-path.json', ['invalid', 1]],
      ['invalid-malformed-enum.json', ['invalid', 1]],
      ['unavailable-racing-analysis.json', ['unavailable', 3]],
    ]);
    for (const [file, [classification, exitCode]] of expected) {
      assertFixtureOutcome(
        file,
        join(resultsFixtures, file),
        { classification, exitCode },
        { advisory: true },
      );
    }
  },
);

test('fixtures stay small regular JSON files', () => {
  for (const root of [contractRoot, resultsFixtures]) {
    for (const path of listFiles(root)) {
      if (!path.endsWith('.json')) continue;
      assert.ok(statSync(path).size < 32768, relative(workspaceRoot, path));
      JSON.parse(readFileSync(path, 'utf8'));
    }
  }
});
