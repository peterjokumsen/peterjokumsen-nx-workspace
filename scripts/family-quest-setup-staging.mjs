#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

export const SETUP_CONFIG_FILE = '.env.local';
export const SETUP_TRUST_POLICY_FILE = 'staging-trust.json';

function isInsideWorkspace(filePath, workspaceRoot) {
  try {
    const offset = relative(
      realpathSync(workspaceRoot),
      realpathSync(filePath),
    );
    return offset === '' || (!offset.startsWith('..') && !isAbsolute(offset));
  } catch {
    return true;
  }
}

function expandHomePath(value, homeDirectory) {
  if (value === '~') {
    return resolve(homeDirectory);
  }
  if (value.startsWith('~/')) {
    return resolve(homeDirectory, value.slice(2));
  }
  return resolve(value);
}

function assertIgnoredByGit(filePath, workspaceRoot) {
  const relativePath = relative(workspaceRoot, filePath);
  if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
    return;
  }
  const result = spawnSync(
    'git',
    ['check-ignore', '--quiet', '--', relativePath],
    {
      cwd: workspaceRoot,
      env: { ...process.env, PATH: '/usr/bin:/bin' },
    },
  );
  if (result.error !== undefined || result.status === 128) {
    return;
  }
  if (result.status !== 0) {
    throw new Error(
      `${relativePath} is not ignored by git. Add it to .gitignore before configuring staging.`,
    );
  }
}

function assertDestinationsAvailable(configPath, trustedPolicyPath, force) {
  if (existsSync(configPath) && !force) {
    throw new Error(
      `${SETUP_CONFIG_FILE} already exists. Re-run with --force only if you intend to replace it.`,
    );
  }
  if (existsSync(trustedPolicyPath) && !force) {
    throw new Error(
      'Trusted staging policy already exists. Re-run with --force only if you intend to replace it.',
    );
  }
}

function resolveValidatedKeyPath(
  serviceAccountKeyPath,
  workspaceRoot,
  homeDirectory,
) {
  const keyPath = expandHomePath(serviceAccountKeyPath, homeDirectory);
  if (!isAbsolute(keyPath)) {
    throw new Error('Service account key path must be absolute.');
  }
  if (!existsSync(keyPath)) {
    throw new Error('Service account key file does not exist.');
  }
  if (isInsideWorkspace(keyPath, workspaceRoot)) {
    throw new Error(
      'Service account key file must be stored outside the worktree.',
    );
  }
  if (process.platform !== 'win32' && (statSync(keyPath).mode & 0o077) !== 0) {
    throw new Error(
      'Service account key file permissions must be 0600 or stricter (for example: chmod 600 <key-path>).',
    );
  }
  return keyPath;
}

function readServiceAccountIdentity(keyPath) {
  let key;
  try {
    key = JSON.parse(readFileSync(keyPath, 'utf8'));
  } catch {
    throw new Error('Service account key file is not valid JSON.');
  }
  const clientEmail = key?.client_email;
  const projectId = key?.project_id;
  if (
    key?.type !== 'service_account' ||
    typeof clientEmail !== 'string' ||
    clientEmail.trim() === '' ||
    typeof projectId !== 'string' ||
    projectId.trim() === ''
  ) {
    throw new Error(
      'Service account key file is not a valid service-account credential.',
    );
  }
  return { clientEmail, projectId };
}

function assertRequiredSetupValues(values) {
  for (const [label, value] of values) {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`${label} is required.`);
    }
  }
}

function buildConfigLines({
  keyPath,
  spreadsheetId,
  schemaAssetFileId,
  schemaAssetFolderId,
  assetsFolderId,
  identityProvider,
  identitySubject,
  identityDetails,
}) {
  return [
    '# Family Quest staging local development configuration (gitignored, backend-only).',
    'FAMILY_QUEST_REPOSITORY=google-staging',
    'GOOGLE_SERVICE_ACCOUNT_ENV=staging',
    `GOOGLE_SERVICE_ACCOUNT_JSON_PATH=${keyPath}`,
    `FAMILY_QUEST_SPREADSHEET_ID=${spreadsheetId.trim()}`,
    `FAMILY_QUEST_SCHEMA_ASSET_FILE_ID=${schemaAssetFileId.trim()}`,
    `FAMILY_QUEST_SCHEMA_ASSET_FOLDER_ID=${schemaAssetFolderId.trim()}`,
    ...(assetsFolderId?.trim()
      ? [`FAMILY_QUEST_ASSETS_FOLDER_ID=${assetsFolderId.trim()}`]
      : []),
    `FAMILY_QUEST_LOCAL_IDENTITY_PROVIDER=${identityProvider}`,
    `FAMILY_QUEST_LOCAL_IDENTITY_SUBJECT=${identitySubject.trim()}`,
    `FAMILY_QUEST_LOCAL_IDENTITY_DETAILS=${identityDetails.trim()}`,
    '',
  ].join('\n');
}

function buildTrustPolicy({
  clientEmail,
  projectId,
  spreadsheetId,
  schemaAssetFileId,
  schemaAssetFolderId,
  assetsFolderId,
}) {
  return {
    environment: 'staging',
    serviceAccountEmail: clientEmail,
    projectId,
    spreadsheetIds: [spreadsheetId.trim()],
    schemaAssetFileIds: [schemaAssetFileId.trim()],
    schemaAssetFolderIds: [schemaAssetFolderId.trim()],
    assetsFolderIds: assetsFolderId?.trim() ? [assetsFolderId.trim()] : [],
  };
}

function writePrivateFile(filePath, content) {
  writeFileSync(filePath, content, { mode: 0o600 });
  chmodSync(filePath, 0o600);
}

export function writeStagingSetupFiles({
  workspaceRoot = process.cwd(),
  homeDirectory = homedir(),
  serviceAccountKeyPath,
  spreadsheetId,
  schemaAssetFileId,
  schemaAssetFolderId,
  assetsFolderId,
  identityProvider = 'github',
  identitySubject,
  identityDetails = 'Local Staging Preview',
  trustedPolicyPath = resolve(
    homeDirectory,
    '.config/family-quest',
    SETUP_TRUST_POLICY_FILE,
  ),
  configPath = resolve(workspaceRoot, SETUP_CONFIG_FILE),
  force = false,
}) {
  assertDestinationsAvailable(configPath, trustedPolicyPath, force);
  const keyPath = resolveValidatedKeyPath(
    serviceAccountKeyPath,
    workspaceRoot,
    homeDirectory,
  );
  const identity = readServiceAccountIdentity(keyPath);
  assertRequiredSetupValues([
    ['Spreadsheet ID', spreadsheetId],
    ['Schema asset file ID', schemaAssetFileId],
    ['Schema asset folder ID', schemaAssetFolderId],
    ['Identity subject', identitySubject],
  ]);
  if (!['github', 'microsoft-entra'].includes(identityProvider)) {
    throw new Error('Identity provider must be github or microsoft-entra.');
  }
  assertIgnoredByGit(configPath, workspaceRoot);

  const setup = {
    keyPath,
    spreadsheetId,
    schemaAssetFileId,
    schemaAssetFolderId,
    assetsFolderId,
    identityProvider,
    identitySubject,
    identityDetails,
  };
  const policy = buildTrustPolicy({
    ...identity,
    spreadsheetId,
    schemaAssetFileId,
    schemaAssetFolderId,
    assetsFolderId,
  });
  mkdirSync(dirname(trustedPolicyPath), { recursive: true, mode: 0o700 });
  writePrivateFile(configPath, buildConfigLines(setup));
  writePrivateFile(trustedPolicyPath, `${JSON.stringify(policy, null, 2)}\n`);
  return { configPath, trustedPolicyPath };
}

async function promptInteractive(workspaceRoot, homeDirectory) {
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const ask = async (label, defaultValue) => {
    const suffix = defaultValue ? ` [${defaultValue}]` : '';
    const answer = (await readline.question(`${label}${suffix}: `)).trim();
    return answer || defaultValue || '';
  };
  try {
    const serviceAccountKeyPath = await ask(
      'Path to existing staging service-account JSON key (outside worktree)',
      resolve(
        homeDirectory,
        '.config/family-quest/staging-service-account.json',
      ),
    );
    const spreadsheetId = await ask('Staging spreadsheet ID');
    const schemaAssetFileId = await ask(
      'Staging schema.json Drive file ID (environment-local mirror)',
    );
    const schemaAssetFolderId = await ask(
      'Staging schema.json Drive folder ID',
    );
    const assetsFolderId = await ask(
      'Staging private assets Drive folder ID (optional)',
    );
    const identityProvider = await ask(
      'Local-only simulated identity provider (github or microsoft-entra)',
      'github',
    );
    const identitySubject = await ask(
      'Local-only simulated identity subject (must match an active staging member)',
      'synthetic-robin',
    );
    const identityDetails = await ask(
      'Local-only simulated identity display details',
      'Local Staging Preview',
    );
    const force = process.argv.includes('--force');
    return {
      workspaceRoot,
      homeDirectory,
      serviceAccountKeyPath,
      spreadsheetId,
      schemaAssetFileId,
      schemaAssetFolderId,
      assetsFolderId,
      identityProvider,
      identitySubject,
      identityDetails,
      force,
    };
  } finally {
    readline.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const workspaceRoot = process.cwd();
  const homeDirectory = homedir();
  try {
    const options = await promptInteractive(workspaceRoot, homeDirectory);
    const written = writeStagingSetupFiles(options);
    process.stdout.write(
      `Wrote gitignored staging config at ${relative(workspaceRoot, written.configPath) || written.configPath} and trusted policy at ${written.trustedPolicyPath}.\n`,
    );
    process.stdout.write(
      'Validate offline with `pnpm family-quest:check:staging`, then start with `pnpm family-quest:dev:staging`.\n',
    );
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'Family Quest staging setup failed.'}\n`,
    );
    process.exitCode = 1;
  }
}
