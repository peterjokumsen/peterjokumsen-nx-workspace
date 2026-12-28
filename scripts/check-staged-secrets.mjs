#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const FORBIDDEN_EXACT_NAMES = new Set([
  '.env',
  '.env.local',
  '.family-quest.local.json',
  'local.settings.json',
  'appsettings.json',
  'credentials.json',
]);

const FORBIDDEN_SUFFIXES = ['.pem', '.key', '.p12', '.pfx'];

const CONTENT_PATTERNS = [
  {
    reason: 'private key PEM material',
    pattern: /-----BEGIN (?:RSA )?PRIVATE KEY-----/,
  },
  {
    reason: 'service-account private_key field',
    pattern: /["']private_key["']\s*:/,
  },
  {
    reason: 'inline Google service-account JSON environment value',
    pattern: /GOOGLE_SERVICE_ACCOUNT_JSON\s*=\s*[^\s#]/,
  },
  {
    reason: 'Google API key pattern',
    pattern: /AIza[0-9A-Za-z_-]{35}/,
  },
];

export function stagedPathIssue(filePath) {
  const normalized = filePath.replaceAll('\\', '/');
  const name = basename(normalized).toLowerCase();
  const isExample = name.endsWith('.example') || name.includes('.example.');
  if (isExample) {
    return null;
  }
  if (FORBIDDEN_EXACT_NAMES.has(name)) {
    return 'forbidden local configuration or credential file name';
  }
  if (name.startsWith('.env.')) {
    return 'forbidden environment file name';
  }
  if (
    name.startsWith('service-account') ||
    name.includes('service-account') ||
    name.includes('service_account')
  ) {
    return 'forbidden service-account credential file name';
  }
  if (FORBIDDEN_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
    return 'forbidden credential file extension';
  }
  if (name.startsWith('.family-quest.') && name.endsWith('.json')) {
    return 'forbidden Family Quest local configuration file name';
  }
  return null;
}

export function stagedContentIssue(content) {
  for (const { reason, pattern } of CONTENT_PATTERNS) {
    if (pattern.test(content)) {
      return reason;
    }
  }
  return null;
}

export function findStagedSecretIssues(entries) {
  const issues = [];
  for (const entry of entries) {
    const pathIssue = stagedPathIssue(entry.path);
    if (pathIssue !== null) {
      issues.push({ path: entry.path, reason: pathIssue });
      continue;
    }
    const contentIssue = stagedContentIssue(entry.content ?? '');
    if (contentIssue !== null) {
      issues.push({ path: entry.path, reason: contentIssue });
    }
  }
  return issues;
}

const GIT_COMMAND = process.platform === 'win32' ? 'git.exe' : '/usr/bin/git';

function git(args, cwd, encoding = 'utf8') {
  return spawnSync(GIT_COMMAND, args, {
    cwd,
    encoding,
    env: { ...process.env, PATH: '/usr/bin:/bin' },
  });
}

export function collectStagedEntries(cwd = process.cwd()) {
  const names = git(
    ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'],
    cwd,
  );
  if (names.status !== 0) {
    throw new Error('Unable to list staged files for secret guard.');
  }
  const paths = names.stdout.split('\0').filter((path) => path !== '');
  const entries = [];
  for (const path of paths) {
    const content = git(['show', `:${path}`], cwd);
    entries.push({
      path,
      content: content.status === 0 ? content.stdout : '',
    });
  }
  return entries;
}

export function runStagedSecretGuard(cwd = process.cwd()) {
  const issues = findStagedSecretIssues(collectStagedEntries(cwd));
  if (issues.length === 0) {
    return { ok: true, issues: [] };
  }
  return { ok: false, issues };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = runStagedSecretGuard();
    if (!result.ok) {
      for (const issue of result.issues) {
        process.stderr.write(
          `Refusing staged file ${issue.path}: ${issue.reason}.\n`,
        );
      }
      process.stderr.write(
        'Remove secret material from staging and store credentials outside the repository.\n',
      );
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'Staged secret guard failed.'}\n`,
    );
    process.exitCode = 1;
  }
}
