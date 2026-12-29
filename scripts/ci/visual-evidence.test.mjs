import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  readExpectedCoverage,
  stageAggregatedVisualEvidence,
} from './visual-evidence.mjs';

function writeFile(root, relativePath, content) {
  const target = join(root, ...relativePath.split('/'));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function createVisualWorkspace(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    artifactsRoot: join(root, 'artifacts'),
    outputDir: join(root, 'output'),
  };
}

function expectedCoverage(app, device, state) {
  return {
    expected: [
      {
        platform: 'web',
        app,
        device,
        state,
        theme: 'light',
      },
    ],
  };
}

test('aggregates per-project screenshots and expected coverage into one visual artifact', (t) => {
  const { artifactsRoot, outputDir } = createVisualWorkspace(t, 'visual-ev-');
  writeFile(
    join(artifactsRoot, 'e2e-evidence-family-quest'),
    'screenshots/family-quest/mobile-chrome/home-light-rpg.png',
    'png-fq',
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-family-quest'),
    'expected-coverage.json',
    JSON.stringify(
      expectedCoverage('family-quest', 'mobile-chrome', 'home-light-rpg'),
    ),
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-synthetic-demo'),
    'screenshots/synthetic-demo/desktop-chrome/overview-light.png',
    'png-demo',
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-synthetic-demo'),
    'expected-coverage.json',
    JSON.stringify(
      expectedCoverage('synthetic-demo', 'desktop-chrome', 'overview-light'),
    ),
  );

  const summary = stageAggregatedVisualEvidence({
    artifactsRoot,
    projects: ['family-quest', 'synthetic-demo'],
    outputDir,
  });

  assert.equal(summary.screenshotCount, 2);
  assert.equal(summary.expectedScenarioCount, 2);
  assert.deepEqual(summary.missingProjects, []);
  assert.deepEqual(summary.malformedCoverageProjects, []);
  assert.equal(
    readFileSync(
      join(outputDir, 'family-quest', 'mobile-chrome', 'home-light-rpg.png'),
      'utf8',
    ),
    'png-fq',
  );
  assert.equal(
    readFileSync(
      join(outputDir, 'synthetic-demo', 'desktop-chrome', 'overview-light.png'),
      'utf8',
    ),
    'png-demo',
  );
  const coverage = JSON.parse(
    readFileSync(join(outputDir, 'expected-coverage.json'), 'utf8'),
  );
  assert.equal(coverage.expected.length, 2);
  assert.ok(existsSync(join(outputDir, 'visual-evidence-summary.json')));
});

test('supports a single downloaded artifact extracted directly into the root', (t) => {
  const { artifactsRoot, outputDir } = createVisualWorkspace(
    t,
    'visual-ev-direct-',
  );
  writeFile(
    artifactsRoot,
    'screenshots/family-quest/mobile-chrome/home-light.png',
    'png-direct',
  );
  writeFile(
    artifactsRoot,
    'expected-coverage.json',
    JSON.stringify(
      expectedCoverage('family-quest', 'mobile-chrome', 'home-light'),
    ),
  );

  const summary = stageAggregatedVisualEvidence({
    artifactsRoot,
    projects: ['family-quest'],
    outputDir,
  });

  assert.equal(summary.screenshotCount, 1);
  assert.equal(summary.expectedScenarioCount, 1);
  assert.deepEqual(summary.missingProjects, []);
  assert.equal(
    readFileSync(
      join(outputDir, 'family-quest', 'mobile-chrome', 'home-light.png'),
      'utf8',
    ),
    'png-direct',
  );
});

test('reports missing artifacts, malformed coverage and ignored screenshots honestly', (t) => {
  const { artifactsRoot, outputDir } = createVisualWorkspace(
    t,
    'visual-ev-bad-',
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-valid-project'),
    'screenshots/valid-project/mobile-chrome/home.png',
    'png',
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-valid-project'),
    'expected-coverage.json',
    JSON.stringify(expectedCoverage('valid-project', 'mobile-chrome', 'home')),
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-malformed-project'),
    'screenshots/flat.png',
    'png',
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-malformed-project'),
    'expected-coverage.json',
    '{not-json',
  );

  const summary = stageAggregatedVisualEvidence({
    artifactsRoot,
    projects: ['valid-project', 'missing-project', 'malformed-project'],
    outputDir,
  });

  assert.deepEqual(summary.missingProjects, ['missing-project']);
  assert.deepEqual(summary.malformedCoverageProjects, ['malformed-project']);
  assert.equal(summary.screenshotCount, 1);
  assert.equal(summary.ignoredScreenshots, 1);
  assert.equal(summary.expectedScenarioCount, 1);
});

test('rejects unsafe symlinks in visual evidence', (t) => {
  const { root, artifactsRoot, outputDir } = createVisualWorkspace(
    t,
    'visual-ev-sec-',
  );
  const artifactDir = join(artifactsRoot, 'e2e-evidence-unsafe-project');
  mkdirSync(join(artifactDir, 'screenshots', 'unsafe-project', 'mobile'), {
    recursive: true,
  });
  writeFile(artifactDir, 'screenshots/unsafe-project/mobile/home.png', 'png');
  symlinkSync(
    join(artifactDir, 'screenshots/unsafe-project/mobile/home.png'),
    join(artifactDir, 'screenshots/unsafe-project/mobile/link.png'),
  );
  assert.throws(
    () =>
      stageAggregatedVisualEvidence({
        artifactsRoot,
        projects: ['unsafe-project'],
        outputDir,
      }),
    /unsafe symlink/i,
  );

  assert.deepEqual(readExpectedCoverage(join(root, 'missing-coverage.json')), {
    status: 'absent',
    scenarios: [],
  });
  const coverageFile = join(root, 'coverage.json');
  writeFileSync(
    coverageFile,
    JSON.stringify(expectedCoverage('unsafe-project', 'mobile', 'home')),
  );
  const symlinkCoverage = join(root, 'coverage-link.json');
  symlinkSync(coverageFile, symlinkCoverage);
  assert.throws(
    () => readExpectedCoverage(symlinkCoverage),
    /unsafe expected coverage/i,
  );
});
