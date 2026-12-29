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
  normalizeVisualProvenance,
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

test('preserves immutable source run provenance in the aggregated artifact', (t) => {
  const { artifactsRoot, outputDir } = createVisualWorkspace(
    t,
    'visual-ev-prov-',
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-family-quest'),
    'screenshots/family-quest/mobile-chrome/home-light.png',
    'png',
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-family-quest'),
    'expected-coverage.json',
    JSON.stringify(
      expectedCoverage('family-quest', 'mobile-chrome', 'home-light'),
    ),
  );
  const sha = 'a'.repeat(40);
  const summary = stageAggregatedVisualEvidence({
    artifactsRoot,
    projects: ['family-quest'],
    outputDir,
    sha: sha.toUpperCase(),
    runId: '52504906352',
    runAttempt: '2',
  });

  assert.deepEqual(summary.provenance, {
    sha,
    runId: 52504906352,
    runAttempt: 2,
  });
  const stored = JSON.parse(
    readFileSync(join(outputDir, 'visual-evidence-summary.json'), 'utf8'),
  );
  assert.deepEqual(stored.provenance, summary.provenance);
  assert.equal(
    normalizeVisualProvenance({ sha: null, runId: null, runAttempt: null }),
    null,
  );
  assert.throws(
    () => normalizeVisualProvenance({ sha }),
    /requires sha, runId and runAttempt/i,
  );
  assert.throws(
    () => normalizeVisualProvenance({ sha: 'abc', runId: 1, runAttempt: 1 }),
    /40-character commit SHA/i,
  );
  assert.throws(
    () => normalizeVisualProvenance({ sha, runId: 0, runAttempt: 1 }),
    /runId must be a positive integer/i,
  );
  assert.throws(
    () => normalizeVisualProvenance({ sha, runId: 1, runAttempt: 0 }),
    /runAttempt must be a positive integer/i,
  );
});

test('keeps stable identifiers across projects, devices, themes and states', (t) => {
  const { artifactsRoot, outputDir } = createVisualWorkspace(
    t,
    'visual-ev-id-',
  );
  const cases = [
    ['alpha', 'desktop-chrome', 'home-light-rpg', 'light'],
    ['alpha', 'mobile-chrome', 'home-dark-pixel', 'dark'],
    ['beta', 'desktop-chrome', 'home-light-rpg', 'light'],
  ];
  for (const [app, device, state, theme] of cases) {
    writeFile(
      join(artifactsRoot, `e2e-evidence-${app}`),
      `screenshots/${app}/${device}/${state}.png`,
      `${app}-${device}-${state}`,
    );
    const path = join(
      artifactsRoot,
      `e2e-evidence-${app}`,
      'expected-coverage.json',
    );
    const existing = existsSync(path)
      ? JSON.parse(readFileSync(path, 'utf8'))
      : { expected: [] };
    existing.expected.push({ platform: 'web', app, device, state, theme });
    writeFile(
      join(artifactsRoot, `e2e-evidence-${app}`),
      'expected-coverage.json',
      JSON.stringify(existing),
    );
  }

  const summary = stageAggregatedVisualEvidence({
    artifactsRoot,
    projects: ['alpha', 'beta'],
    outputDir,
  });

  assert.equal(summary.screenshotCount, 3);
  assert.equal(summary.expectedScenarioCount, 3);
  assert.equal(
    readFileSync(
      join(outputDir, 'alpha', 'desktop-chrome', 'home-light-rpg.png'),
      'utf8',
    ),
    'alpha-desktop-chrome-home-light-rpg',
  );
  assert.equal(
    readFileSync(
      join(outputDir, 'alpha', 'mobile-chrome', 'home-dark-pixel.png'),
      'utf8',
    ),
    'alpha-mobile-chrome-home-dark-pixel',
  );
  assert.equal(
    readFileSync(
      join(outputDir, 'beta', 'desktop-chrome', 'home-light-rpg.png'),
      'utf8',
    ),
    'beta-desktop-chrome-home-light-rpg',
  );
  const coverage = JSON.parse(
    readFileSync(join(outputDir, 'expected-coverage.json'), 'utf8'),
  );
  assert.deepEqual(
    coverage.expected.map((item) => [
      item.app,
      item.device,
      item.state,
      item.theme,
    ]),
    cases,
  );
});

test('rejects duplicate stable screenshot identifiers across project artifacts', (t) => {
  const { artifactsRoot, outputDir } = createVisualWorkspace(
    t,
    'visual-ev-dupe-',
  );
  for (const project of ['alpha', 'beta']) {
    writeFile(
      join(artifactsRoot, `e2e-evidence-${project}`),
      'screenshots/shared-app/desktop-chrome/overview.png',
      project,
    );
  }

  assert.throws(
    () =>
      stageAggregatedVisualEvidence({
        artifactsRoot,
        projects: ['alpha', 'beta'],
        outputDir,
      }),
    /duplicate screenshot identifier 'shared-app\/desktop-chrome\/overview\.png'/i,
  );
});

test('validates project provenance before aggregating screenshots', (t) => {
  const { artifactsRoot, outputDir } = createVisualWorkspace(
    t,
    'visual-ev-prov-ok-',
  );
  const sha = 'a'.repeat(40);
  writeFile(
    join(artifactsRoot, 'e2e-evidence-family-quest'),
    'screenshots/family-quest/mobile-chrome/home-light.png',
    'png',
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-family-quest'),
    'expected-coverage.json',
    JSON.stringify(
      expectedCoverage('family-quest', 'mobile-chrome', 'home-light'),
    ),
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-family-quest'),
    'evidence-summary.json',
    JSON.stringify({
      schemaVersion: 1,
      project: 'family-quest',
      sha,
      runId: 52550873937,
      runAttempt: 2,
    }),
  );

  const summary = stageAggregatedVisualEvidence({
    artifactsRoot,
    projects: ['family-quest'],
    outputDir,
    sha: sha.toUpperCase(),
    runId: '52550873937',
    runAttempt: '2',
  });

  assert.equal(summary.screenshotCount, 1);
  assert.equal(summary.projectEvidence[0].provenanceStatus, 'present');
  assert.deepEqual(summary.missingProvenanceProjects, []);
  assert.deepEqual(summary.mismatchedProvenanceProjects, []);
  assert.deepEqual(summary.provenanceMismatches, []);
});

test('reports mismatched project provenance honestly', (t) => {
  const { artifactsRoot, outputDir } = createVisualWorkspace(
    t,
    'visual-ev-prov-bad-',
  );
  const sha = 'a'.repeat(40);
  writeFile(
    join(artifactsRoot, 'e2e-evidence-family-quest'),
    'screenshots/family-quest/mobile-chrome/home-light.png',
    'png',
  );
  writeFile(
    join(artifactsRoot, 'e2e-evidence-family-quest'),
    'evidence-summary.json',
    JSON.stringify({
      schemaVersion: 1,
      project: 'family-quest',
      sha: 'b'.repeat(40),
      runId: 1,
      runAttempt: 1,
    }),
  );

  const summary = stageAggregatedVisualEvidence({
    artifactsRoot,
    projects: ['family-quest'],
    outputDir,
    sha,
    runId: 2,
    runAttempt: 2,
  });

  assert.equal(summary.screenshotCount, 0);
  assert.equal(summary.projectEvidence[0].provenanceStatus, 'mismatched');
  assert.deepEqual(summary.mismatchedProvenanceProjects, ['family-quest']);
  assert.deepEqual(summary.incompatibleProvenanceProjects, ['family-quest']);
  assert.equal(summary.provenanceMismatches.length, 1);
  assert.match(
    summary.provenanceMismatches[0].reason,
    /commit SHA, run ID or run attempt/i,
  );
});

test('reports missing project provenance honestly', (t) => {
  const { artifactsRoot, outputDir } = createVisualWorkspace(
    t,
    'visual-ev-prov-missing-',
  );
  const sha = 'a'.repeat(40);
  writeFile(
    join(artifactsRoot, 'e2e-evidence-family-quest'),
    'screenshots/family-quest/mobile-chrome/home-light.png',
    'png',
  );

  const summary = stageAggregatedVisualEvidence({
    artifactsRoot,
    projects: ['family-quest'],
    outputDir,
    sha,
    runId: '2',
    runAttempt: '2',
  });

  assert.equal(summary.screenshotCount, 0);
  assert.equal(summary.projectEvidence[0].provenanceStatus, 'missing');
  assert.deepEqual(summary.missingProvenanceProjects, ['family-quest']);
  assert.deepEqual(summary.incompatibleProvenanceProjects, ['family-quest']);
});

test('handles mixed-attempt partial reruns without misattribution', (t) => {
  const { artifactsRoot, outputDir } = createVisualWorkspace(
    t,
    'visual-ev-mixed-',
  );
  const sha = 'a'.repeat(40);
  for (const project of ['alpha', 'beta']) {
    writeFile(
      join(artifactsRoot, `e2e-evidence-${project}`),
      `screenshots/${project}/desktop-chrome/overview.png`,
      project,
    );
    writeFile(
      join(artifactsRoot, `e2e-evidence-${project}`),
      'expected-coverage.json',
      JSON.stringify(expectedCoverage(project, 'desktop-chrome', 'overview')),
    );
    writeFile(
      join(artifactsRoot, `e2e-evidence-${project}`),
      'evidence-summary.json',
      JSON.stringify({
        schemaVersion: 1,
        project,
        sha,
        runId: 99,
        runAttempt: project === 'alpha' ? 2 : 1,
      }),
    );
  }

  const summary = stageAggregatedVisualEvidence({
    artifactsRoot,
    projects: ['alpha', 'beta'],
    outputDir,
    sha,
    runId: 99,
    runAttempt: 2,
  });

  assert.equal(summary.screenshotCount, 1);
  assert.equal(summary.expectedScenarioCount, 1);
  assert.equal(summary.projectEvidence[0].provenanceStatus, 'present');
  assert.equal(summary.projectEvidence[1].provenanceStatus, 'mismatched');
  assert.deepEqual(summary.mismatchedProvenanceProjects, ['beta']);
  assert.deepEqual(summary.incompatibleProvenanceProjects, ['beta']);
  assert.equal(
    readFileSync(
      join(outputDir, 'alpha', 'desktop-chrome', 'overview.png'),
      'utf8',
    ),
    'alpha',
  );
  assert.equal(existsSync(join(outputDir, 'beta')), false);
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
