import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';

const SKIPPED_DIRECTORIES = new Set([
  '.angular',
  '.cache',
  '.git',
  '.nx',
  'coverage',
  'dist',
  'node_modules',
  'report',
]);

export const JEST_CONFIG_FILES = [
  'jest.config.cjs',
  'jest.config.js',
  'jest.config.mjs',
  'jest.config.ts',
];

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

export function assertSafeRelativePath(value, label) {
  assert(
    typeof value === 'string' &&
      value.length > 0 &&
      !value.includes('\\') &&
      !value.includes(':') &&
      !value.startsWith('/') &&
      !value.split('/').includes('..') &&
      !value.split('/').includes(''),
    `${label} must be a safe relative path.`,
  );
}

export function hasJestConfig(projectDir) {
  return JEST_CONFIG_FILES.some((name) => existsSync(join(projectDir, name)));
}

function walkProjectConfigs(workspaceRoot, onProjectConfig) {
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) {
          continue;
        }
        visit(join(directory, entry.name));
        continue;
      }
      if (entry.isFile() && entry.name === 'project.json') {
        onProjectConfig(directory, join(directory, entry.name));
      }
    }
  };
  visit(workspaceRoot);
}

export function discoverJestProjects(workspaceRoot = process.cwd()) {
  const entries = [];
  walkProjectConfigs(workspaceRoot, (projectDir, projectFile) => {
    let configuration;
    try {
      configuration = JSON.parse(readFileSync(projectFile, 'utf8'));
    } catch {
      throw new Error(`Invalid Nx project configuration: ${projectFile}`);
    }
    const name =
      typeof configuration?.name === 'string' &&
      configuration.name.trim().length > 0
        ? configuration.name.trim()
        : basename(projectDir);
    if (!hasJestConfig(projectDir)) {
      return;
    }
    const projectRoot = relative(workspaceRoot, projectDir)
      .split(sep)
      .join('/');
    assertSafeRelativePath(projectRoot, `Coverage root for ${name}`);
    entries.push({
      project: name,
      projectRoot,
      coverageDirectory: `coverage/${projectRoot}`,
      lcovPath: `coverage/${projectRoot}/lcov.info`,
    });
  });
  return entries
    .filter(
      (entry, index) =>
        entries.findIndex(
          (candidate) => candidate.project === entry.project,
        ) === index,
    )
    .sort((left, right) => left.project.localeCompare(right.project));
}
