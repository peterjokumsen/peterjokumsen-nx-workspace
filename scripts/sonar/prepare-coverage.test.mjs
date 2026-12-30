import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { cleanupTempDir, makeTempDir } from '../ci/test-helpers.mjs';
import {
  parseLcov,
  prepareCoverage,
  validateLcovSourcePaths,
} from './prepare-coverage.mjs';

function writeProject(root, projectRoot, name) {
  mkdirSync(join(root, projectRoot), { recursive: true });
  writeFileSync(
    join(root, projectRoot, 'project.json'),
    `${JSON.stringify({ name, projectRoot, targets: {} }, null, 2)}\n`,
  );
  writeFileSync(
    join(root, projectRoot, 'jest.config.ts'),
    'export default {};\n',
  );
}

function writeSource(root, relativePath) {
  mkdirSync(join(root, relativePath, '..'), { recursive: true });
  writeFileSync(join(root, relativePath), 'export const value = 1;\n');
}

function createFixture() {
  const root = makeTempDir('sonar-coverage-');
  writeProject(root, 'apps/alpha', 'alpha');
  writeProject(root, 'libs/beta', 'beta');
  writeProject(root, 'tools/ci', 'ci-contracts');
  rmSync(join(root, 'tools/ci/jest.config.ts'));
  writeSource(root, 'apps/alpha/src/a.ts');
  writeSource(root, 'libs/beta/src/b.ts');
  return root;
}

function lcovFor(source) {
  return [`SF:${source}`, 'DA:1,1', 'DA:2,0', 'end_of_record', ''].join('\n');
}

const silentLogger = { error() {}, log() {} };

test('prepares full-scope merged LCOV from all discovered Jest projects', () => {
  const root = createFixture();
  try {
    const result = prepareCoverage({
      workspaceRoot: root,
      logger: silentLogger,
      runTests({ workspaceRoot, projects }) {
        assert.deepEqual(projects, ['alpha', 'beta']);
        mkdirSync(join(workspaceRoot, 'coverage/apps/alpha'), {
          recursive: true,
        });
        writeFileSync(
          join(workspaceRoot, 'coverage/apps/alpha/lcov.info'),
          lcovFor('src/a.ts'),
        );
        mkdirSync(join(workspaceRoot, 'coverage/libs/beta'), {
          recursive: true,
        });
        writeFileSync(
          join(workspaceRoot, 'coverage/libs/beta/lcov.info'),
          lcovFor('src/b.ts'),
        );
      },
    });

    assert.equal(result.scope, 'full');
    assert.deepEqual(result.projects, ['alpha', 'beta']);
    assert.equal(result.outputPath, 'coverage/sonar/lcov.info');
    assert.equal(result.reports.length, 3);
    assert.deepEqual(
      result.reports.map((report) => report.path),
      [
        'coverage/apps/alpha/lcov.info',
        'coverage/libs/beta/lcov.info',
        'coverage/sonar/lcov.info',
      ],
    );
    for (const report of result.reports) {
      assert.equal(report.language, 'javascript');
      assert.equal(report.status, 'available');
      assert.ok(report.bytes > 0);
      assert.match(report.sha256, /^[a-f0-9]{64}$/);
    }
    const merged = readFileSync(join(root, 'coverage/sonar/lcov.info'), 'utf8');
    assert.match(merged, /SF:apps\/alpha\/src\/a\.ts/);
    assert.match(merged, /SF:libs\/beta\/src\/b\.ts/);
    assert.deepEqual(parseLcov(merged), { sources: 2, lineRecords: 4 });
    const summary = JSON.parse(
      readFileSync(join(root, 'coverage/sonar/coverage-summary.json'), 'utf8'),
    );
    assert.equal(summary.scope, 'full');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fails closed on missing, stale, empty and malformed coverage reports', () => {
  for (const scenario of ['missing', 'stale', 'empty', 'malformed']) {
    const root = createFixture();
    try {
      const result = prepareCoverage({
        workspaceRoot: root,
        logger: silentLogger,
        runTests({ workspaceRoot }) {
          const alphaDir = join(workspaceRoot, 'coverage/apps/alpha');
          mkdirSync(alphaDir, { recursive: true });
          const alphaPath = join(alphaDir, 'lcov.info');
          if (scenario === 'missing') {
            mkdirSync(join(workspaceRoot, 'coverage/libs/beta'), {
              recursive: true,
            });
            writeFileSync(
              join(workspaceRoot, 'coverage/libs/beta/lcov.info'),
              lcovFor('libs/beta/src/b.ts'),
            );
            return;
          }
          if (scenario === 'stale') {
            writeFileSync(alphaPath, lcovFor('apps/alpha/src/a.ts'));
            const old = new Date(Date.now() - 60_000);
            utimesSync(alphaPath, old, old);
          } else if (scenario === 'empty') {
            writeFileSync(alphaPath, '');
          } else {
            writeFileSync(alphaPath, 'SF:\nDA:\nend_of_record\n');
          }
          mkdirSync(join(workspaceRoot, 'coverage/libs/beta'), {
            recursive: true,
          });
          writeFileSync(
            join(workspaceRoot, 'coverage/libs/beta/lcov.info'),
            lcovFor('libs/beta/src/b.ts'),
          );
        },
      });

      assert.notEqual(result.scope, 'full');
      assert.ok(result.problems.length > 0);
      assert.equal(result.outputPath, null);
      assert.equal(existsSync(join(root, 'coverage/sonar/lcov.info')), false);
      const alpha = result.reports.find(
        (report) => report.path === 'coverage/apps/alpha/lcov.info',
      );
      assert.equal(
        alpha?.status,
        scenario === 'missing' || scenario === 'stale' ? scenario : 'invalid',
      );
      assert.equal(result.reports.at(-1)?.path, 'coverage/libs/beta/lcov.info');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('fails closed when the coverage test command fails and removes stale reports', () => {
  const root = createFixture();
  try {
    const staleDir = join(root, 'coverage/apps/alpha');
    mkdirSync(staleDir, { recursive: true });
    writeFileSync(join(staleDir, 'lcov.info'), lcovFor('stale.ts'));
    const result = prepareCoverage({
      workspaceRoot: root,
      logger: silentLogger,
      runTests() {
        throw new Error('tests exploded');
      },
    });
    assert.equal(result.scope, 'unavailable');
    assert.match(result.problems.join('\n'), /tests exploded/);
    assert.equal(existsSync(join(staleDir, 'lcov.info')), false);
    assert.equal(existsSync(join(root, 'coverage/sonar/lcov.info')), false);
  } finally {
    cleanupTempDir(root);
  }
});

test('fails closed when an LCOV source path is missing or escapes the workspace', () => {
  const root = createFixture();
  try {
    assert.throws(
      () => validateLcovSourcePaths(lcovFor('apps/alpha/src/missing.ts'), root),
      /missing/,
    );
    assert.throws(
      () => validateLcovSourcePaths(lcovFor('../escape.ts'), root),
      /unsafe/,
    );
    assert.throws(
      () => validateLcovSourcePaths(lcovFor('apps'), root),
      /not a regular file/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LCOV validation rejects empty entries and mismatched record endings', () => {
  assert.throws(() => parseLcov(''), /no source\/line/);
  assert.throws(() => parseLcov('SF:\nDA:1,1\nend_of_record\n'), /empty SF/);
  assert.throws(() => parseLcov('SF:a.ts\nDA:\nend_of_record\n'), /empty DA/);
  assert.throws(
    () => parseLcov('SF:a.ts\nDA:1,1\n'),
    /mismatched end_of_record/,
  );
  assert.throws(
    () => parseLcov('SF:a.ts\nDA:1,1\nend_of_record\nSF:b.ts\nDA:1,1\n'),
    /mismatched end_of_record/,
  );
});
