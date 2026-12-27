#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { parseFlags, runCliMain } from './cli-args.mjs';

export const MANIFEST_SCHEMA_VERSION = 1;
export const MANIFEST_ARTIFACT_NAME = 'ci-affected-manifest';
export const CI_WORKFLOW_PATH = '.github/workflows/ci-all.yml';
export const EXPECTED_REPOSITORY = 'peterjokumsen/peterjokumsen-nx-workspace';

const SHA_PATTERN = /^[0-9a-f]{40}$/i;
const PROJECT_PATTERN = /^[A-Za-z0-9_./@-]+$/;
const TOP_LEVEL_KEYS = [
  'schemaVersion',
  'repository',
  'workflow',
  'source',
  'affectedProjects',
  'deployableProjects',
  'infrastructureChanged',
];
const WORKFLOW_KEYS = ['path', 'runId', 'runAttempt'];
const SOURCE_KEYS = [
  'event',
  'sha',
  'baseSha',
  'headSha',
  'ref',
  'branch',
  'pr',
];
const PR_KEYS = ['number', 'baseRef', 'headRef', 'baseSha', 'headSha'];

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertOnlyKeys(value, keys, label) {
  assert(isRecord(value), `${label} must be an object.`);
  for (const key of Object.keys(value)) {
    assert(keys.includes(key), `${label} contains unexpected field '${key}'.`);
  }
  for (const key of keys) {
    assert(Object.hasOwn(value, key), `${label} is missing '${key}'.`);
  }
}

export function parseNxProjectList(output) {
  const lines = String(output ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const projects = [];
  for (const line of lines) {
    assertValidProjectName(
      line,
      `Unexpected Nx project discovery output: ${line}`,
    );
    assert(!projects.includes(line), `Duplicate Nx project: ${line}`);
    projects.push(line);
  }
  return projects.sort((left, right) => left.localeCompare(right));
}

function assertValidProjectName(name, message) {
  assert(
    typeof name === 'string' &&
      PROJECT_PATTERN.test(name) &&
      !name.startsWith('/') &&
      !name.split('/').includes('..'),
    message,
  );
}

export function parseJsonProjectList(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Project list is not valid JSON.');
    }
  }
  assert(Array.isArray(parsed), 'Project list must be a JSON array.');
  for (const entry of parsed) {
    assertValidProjectName(
      entry,
      'Project list contains an invalid project name.',
    );
  }
  return [...new Set(parsed)].sort((left, right) => left.localeCompare(right));
}

export function intersectProjects(left, right) {
  const rightSet = new Set(right);
  return left
    .filter((project) => rightSet.has(project))
    .sort((leftItem, rightItem) => leftItem.localeCompare(rightItem));
}

export function listApplicationProjects(workspaceRoot = process.cwd()) {
  const appsDir = join(workspaceRoot, 'apps');
  if (!existsSync(appsDir)) {
    return [];
  }
  const names = [];
  for (const entry of readdirSync(appsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const projectFile = join(appsDir, entry.name, 'project.json');
    if (!existsSync(projectFile)) {
      continue;
    }
    let project;
    try {
      project = JSON.parse(readFileSync(projectFile, 'utf8'));
    } catch {
      throw new Error(`Invalid project configuration: ${projectFile}`);
    }
    if (
      project?.projectType === 'application' &&
      isRecord(project.targets?.build)
    ) {
      names.push(project.name ?? entry.name);
    }
  }
  return [...new Set(names)].sort((left, right) => left.localeCompare(right));
}

function assertManifestScalars({
  repository,
  workflowPath,
  runId,
  runAttempt,
  event,
  sha,
  baseSha,
  headSha,
  ref,
  branch,
  infrastructureChanged,
}) {
  assert(repository === EXPECTED_REPOSITORY, 'Unexpected manifest repository.');
  assert(
    workflowPath === CI_WORKFLOW_PATH,
    'Unexpected manifest workflow path.',
  );
  assert(
    Number.isInteger(Number(runId)) && Number(runId) > 0,
    'Manifest requires a positive runId.',
  );
  assert(
    Number.isInteger(Number(runAttempt)) && Number(runAttempt) > 0,
    'Manifest requires a positive runAttempt.',
  );
  assert(
    event === 'pull_request' || event === 'push',
    'Manifest event must be pull_request or push.',
  );
  for (const [name, value] of [
    ['sha', sha],
    ['baseSha', baseSha],
    ['headSha', headSha],
  ]) {
    assert(
      typeof value === 'string' && SHA_PATTERN.test(value),
      `Manifest requires a 40-character ${name}.`,
    );
  }
  assert(typeof ref === 'string' && ref.length > 0, 'Manifest requires a ref.');
  assert(
    typeof branch === 'string' && branch.length > 0,
    'Manifest requires a branch.',
  );
  assert(
    typeof infrastructureChanged === 'boolean',
    'Manifest requires an infrastructureChanged boolean.',
  );
}

function assertManifestProjects(affectedProjects, deployableProjects) {
  assert(Array.isArray(affectedProjects), 'affectedProjects must be an array.');
  assert(
    Array.isArray(deployableProjects),
    'deployableProjects must be an array.',
  );
  const affected = parseJsonProjectList(affectedProjects);
  const deployable = parseJsonProjectList(deployableProjects);
  for (const project of deployable) {
    assert(
      affected.includes(project),
      `Deployable project '${project}' is not affected.`,
    );
  }
  return { affected, deployable };
}

export function createCiManifest(input) {
  assert(isRecord(input), 'Manifest input must be an object.');
  const {
    repository = EXPECTED_REPOSITORY,
    workflowPath = CI_WORKFLOW_PATH,
    runId,
    runAttempt,
    event,
    sha,
    baseSha,
    headSha,
    ref,
    branch,
    pr,
    affectedProjects,
    deployableProjects,
    infrastructureChanged,
  } = input;

  assertManifestScalars({
    repository,
    workflowPath,
    runId,
    runAttempt,
    event,
    sha,
    baseSha,
    headSha,
    ref,
    branch,
    infrastructureChanged,
  });
  const { affected, deployable } = assertManifestProjects(
    affectedProjects,
    deployableProjects,
  );

  let normalizedPr;
  if (event === 'pull_request') {
    assert(isRecord(pr), 'Pull request manifest requires pr context.');
    assertOnlyKeys(pr, PR_KEYS, 'source.pr');
    assert(
      Number.isInteger(Number(pr.number)) && Number(pr.number) > 0,
      'source.pr.number must be a positive integer.',
    );
    assert(
      typeof pr.baseRef === 'string' && pr.baseRef.length > 0,
      'source.pr.baseRef is required.',
    );
    assert(
      typeof pr.headRef === 'string' && pr.headRef.length > 0,
      'source.pr.headRef is required.',
    );
    for (const key of ['baseSha', 'headSha']) {
      assert(
        typeof pr[key] === 'string' && SHA_PATTERN.test(pr[key]),
        `source.pr.${key} must be a 40-character SHA.`,
      );
    }
    assert(
      pr.baseSha === baseSha,
      'source.pr.baseSha must equal source.baseSha.',
    );
    assert(
      pr.headSha === headSha,
      'source.pr.headSha must equal source.headSha.',
    );
    normalizedPr = {
      number: Number(pr.number),
      baseRef: pr.baseRef,
      headRef: pr.headRef,
      baseSha: pr.baseSha,
      headSha: pr.headSha,
    };
  } else {
    assert(pr === undefined, 'Push manifest must not include pr context.');
  }

  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    repository,
    workflow: {
      path: workflowPath,
      runId: Number(runId),
      runAttempt: Number(runAttempt),
    },
    source: {
      event,
      sha,
      baseSha,
      headSha,
      ref,
      branch,
      ...(normalizedPr ? { pr: normalizedPr } : {}),
    },
    affectedProjects: affected,
    deployableProjects: deployable,
    infrastructureChanged,
  };
}

export function validateCiManifest(manifest) {
  assert(isRecord(manifest), 'Manifest must be a JSON object.');
  assertOnlyKeys(manifest, TOP_LEVEL_KEYS, 'manifest');
  assert(
    manifest.schemaVersion === MANIFEST_SCHEMA_VERSION,
    `Unsupported manifest schema version: ${String(manifest.schemaVersion)}`,
  );
  assertOnlyKeys(manifest.workflow, WORKFLOW_KEYS, 'manifest.workflow');
  const hasPr = Object.hasOwn(manifest.source, 'pr');
  assertOnlyKeys(
    manifest.source,
    hasPr ? SOURCE_KEYS : SOURCE_KEYS.filter((key) => key !== 'pr'),
    'manifest.source',
  );
  const rebuilt = createCiManifest({
    repository: manifest.repository,
    workflowPath: manifest.workflow.path,
    runId: manifest.workflow.runId,
    runAttempt: manifest.workflow.runAttempt,
    ...manifest.source,
    affectedProjects: manifest.affectedProjects,
    deployableProjects: manifest.deployableProjects,
    infrastructureChanged: manifest.infrastructureChanged,
  });
  assert(
    JSON.stringify(rebuilt) === JSON.stringify(manifest),
    'Manifest is not canonical.',
  );
  return manifest;
}

function writeOutput(outputPath, content) {
  if (!outputPath) {
    return;
  }
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, content);
}

function runCli(argv) {
  const [mode, ...rest] = argv;
  const options = parseFlags(rest);

  switch (mode) {
    case 'parse': {
      const projects = parseNxProjectList(readFileSync(options.input, 'utf8'));
      writeOutput(options.output, `${JSON.stringify(projects)}\n`);
      process.stdout.write(`${JSON.stringify(projects)}\n`);
      return;
    }
    case 'prepare': {
      const affected = parseNxProjectList(
        readFileSync(options.affectedFile, 'utf8'),
      );
      const e2eCandidates = parseNxProjectList(
        readFileSync(options.ciE2eFile, 'utf8'),
      );
      const appProjects = listApplicationProjects(
        options.workspaceRoot ?? process.cwd(),
      );
      const diff = spawnSync(
        'git',
        ['diff', '--name-only', `${options.baseSha}...${options.headSha}`],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: '/usr/local/bin:/usr/bin:/bin',
          },
        },
      );
      if (diff.status !== 0) {
        throw new Error(`Failed to inspect changed paths: ${diff.stderr}`);
      }
      const changed = diff.stdout.split(/\r?\n/).filter(Boolean);
      const outputs = {
        affected_projects: JSON.stringify(affected),
        deployable_candidates: JSON.stringify(
          intersectProjects(affected, appProjects),
        ),
        ci_e2e_projects: JSON.stringify(
          intersectProjects(affected, e2eCandidates),
        ),
        infrastructure_changed: changed.some((path) =>
          path.startsWith('.biceps/'),
        )
          ? 'true'
          : 'false',
        base_sha: options.baseSha,
        head_sha: options.headSha,
      };
      if (options.githubOutput) {
        const lines = Object.entries(outputs).map(
          ([key, value]) => `${key}=${value}\n`,
        );
        appendFileSync(options.githubOutput, lines.join(''));
      }
      process.stdout.write(`${JSON.stringify(outputs)}\n`);
      return;
    }
    case 'create': {
      const manifest = validateCiManifest(
        createCiManifest({
          repository: options.repository ?? process.env.GITHUB_REPOSITORY,
          workflowPath: options.workflowPath ?? CI_WORKFLOW_PATH,
          runId: options.runId ?? process.env.GITHUB_RUN_ID,
          runAttempt: options.runAttempt ?? process.env.GITHUB_RUN_ATTEMPT,
          event: options.event ?? process.env.GITHUB_EVENT_NAME,
          sha: options.sha ?? process.env.GITHUB_SHA,
          baseSha: options.baseSha,
          headSha: options.headSha,
          ref: options.ref ?? process.env.GITHUB_REF,
          branch: options.branch,
          pr:
            (options.event ?? process.env.GITHUB_EVENT_NAME) === 'pull_request'
              ? {
                  number: options.prNumber,
                  baseRef: options.prBaseRef,
                  headRef: options.prHeadRef,
                  baseSha: options.baseSha,
                  headSha: options.headSha,
                }
              : undefined,
          affectedProjects: parseJsonProjectList(
            options.affectedProjects ?? process.env.AFFECTED_PROJECTS,
          ),
          deployableProjects: parseJsonProjectList(
            options.deployableProjects ?? process.env.DEPLOYABLE_PROJECTS,
          ),
          infrastructureChanged:
            (options.infrastructureChanged ??
              process.env.INFRASTRUCTURE_CHANGED) === 'true',
        }),
      );
      const content = `${JSON.stringify(manifest, null, 2)}\n`;
      if (options.output) {
        writeOutput(options.output, content);
      } else {
        process.stdout.write(content);
      }
      return;
    }
    case 'validate': {
      const raw = readFileSync(options.manifest, 'utf8');
      validateCiManifest(JSON.parse(raw));
      process.stdout.write('valid\n');
      return;
    }
    default:
      throw new Error(`Unknown mode: ${mode ?? '(missing)'}`);
  }
}

runCliMain(import.meta.url, runCli);
