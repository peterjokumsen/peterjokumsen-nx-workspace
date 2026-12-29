import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCENARIO_FIELDS = [
  'platform',
  'app',
  'device',
  'state',
  'theme',
  'outcome',
];

export function walkRegularFiles(rootDir, relativePrefix = '') {
  if (!existsSync(rootDir)) {
    return [];
  }
  const files = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = join(rootDir, entry.name);
    const relPath = relativePrefix
      ? `${relativePrefix}/${entry.name}`
      : entry.name;
    const stat = lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Unsafe symlink in evidence: ${relPath}`);
    }
    if (stat.isDirectory()) {
      files.push(...walkRegularFiles(fullPath, relPath));
    } else if (stat.isFile()) {
      files.push({ relPath, fullPath, size: stat.size });
    } else {
      throw new Error(`Non-regular file in evidence: ${relPath}`);
    }
  }
  return files;
}

export function readOptionalJsonEvidence(filePath, label) {
  if (!existsSync(filePath)) {
    return { status: 'absent', value: null };
  }
  const stat = lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Unsafe ${label} path: ${filePath}`);
  }
  try {
    return {
      status: 'present',
      value: JSON.parse(readFileSync(filePath, 'utf8')),
    };
  } catch {
    return { status: 'malformed', value: null };
  }
}

function isExpectedScenario(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.platform === 'string' &&
    value.platform.trim().length > 0 &&
    typeof value.app === 'string' &&
    value.app.trim().length > 0 &&
    typeof value.device === 'string' &&
    value.device.trim().length > 0 &&
    typeof value.state === 'string' &&
    value.state.trim().length > 0 &&
    (value.theme === undefined || typeof value.theme === 'string') &&
    (value.outcome === undefined || typeof value.outcome === 'string')
  );
}

export function normalizeExpectedScenarios(parsed) {
  const scenarios = Array.isArray(parsed) ? parsed : parsed?.expected;
  if (!Array.isArray(scenarios)) {
    return null;
  }
  const normalized = [];
  for (const scenario of scenarios) {
    if (!isExpectedScenario(scenario)) {
      return null;
    }
    const entry = {};
    for (const field of SCENARIO_FIELDS) {
      if (scenario[field] !== undefined) {
        entry[field] = scenario[field].trim();
      }
    }
    normalized.push(entry);
  }
  return normalized;
}
