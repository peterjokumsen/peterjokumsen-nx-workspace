import {
  IDENTITY_PROVIDERS,
  type IdentityProvider,
} from '@peterjokumsen/family-quest/domain';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  type GoogleServiceAccount,
  resolveGoogleServiceAccountJson,
  signServiceAccountJwt,
} from '@peterjokumsen/family-quest/sheets';
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';

export const STAGING_LOCAL_CONFIG_FILE = '.env.local';
export const TRUSTED_STAGING_POLICY_FILENAME =
  'family-quest/staging-trust.json';
export const MAX_LOCAL_CONFIG_BYTES = 16 * 1024;
export const MAX_SERVICE_ACCOUNT_KEY_BYTES = 64 * 1024;

const REQUIRED_CONFIG_KEYS = [
  'FAMILY_QUEST_REPOSITORY',
  'GOOGLE_SERVICE_ACCOUNT_ENV',
  'GOOGLE_SERVICE_ACCOUNT_JSON_PATH',
  'FAMILY_QUEST_SPREADSHEET_ID',
  'FAMILY_QUEST_SCHEMA_ASSET_FILE_ID',
  'FAMILY_QUEST_SCHEMA_ASSET_FOLDER_ID',
  'FAMILY_QUEST_LOCAL_IDENTITY_PROVIDER',
  'FAMILY_QUEST_LOCAL_IDENTITY_SUBJECT',
  'FAMILY_QUEST_LOCAL_IDENTITY_DETAILS',
] as const;

const OPTIONAL_CONFIG_KEYS = [
  'FAMILY_QUEST_ASSETS_FOLDER_ID',
  'FAMILY_QUEST_EXPECTED_SCHEMA_DIGEST',
] as const;

const ALLOWED_CONFIG_KEYS = new Set<string>([
  ...REQUIRED_CONFIG_KEYS,
  ...OPTIONAL_CONFIG_KEYS,
]);

const ALLOWED_TRUSTED_POLICY_KEYS = new Set([
  'environment',
  'serviceAccountEmail',
  'projectId',
  'spreadsheetIds',
  'schemaAssetFileIds',
  'schemaAssetFolderIds',
  'assetsFolderIds',
]);

export class LocalStagingConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalStagingConfigurationError';
  }
}

export interface LocalStagingIdentity {
  readonly provider: IdentityProvider;
  readonly subject: string;
  readonly userDetails: string;
}

export interface LocalStagingConfig {
  readonly repository: 'google-staging';
  readonly environment: 'staging';
  readonly spreadsheetId: string;
  readonly schemaAssetFileId: string;
  readonly schemaAssetFolderId: string;
  readonly assetsFolderId?: string;
  readonly expectedSchemaDigest?: string;
  readonly serviceAccountKeyPath: string;
  readonly localIdentity: LocalStagingIdentity;
}

export interface TrustedStagingPolicy {
  readonly environment: 'staging';
  readonly serviceAccountEmail: string;
  readonly projectId: string;
  readonly spreadsheetIds: readonly string[];
  readonly schemaAssetFileIds: readonly string[];
  readonly schemaAssetFolderIds: readonly string[];
  readonly assetsFolderIds: readonly string[];
}

export interface LoadedLocalStagingConfiguration {
  readonly config: LocalStagingConfig;
  readonly serviceAccount: GoogleServiceAccount;
  readonly trustedPolicy: TrustedStagingPolicy;
  readonly configPath: string;
  readonly trustedPolicyPath: string;
}

export interface LoadLocalStagingConfigurationOptions {
  readonly workspaceRoot?: string;
  readonly homeDirectory?: string;
  readonly configPath?: string;
  readonly trustedPolicyPath?: string;
}

export function defaultTrustedStagingPolicyPath(
  homeDirectory = homedir(),
): string {
  return resolve(homeDirectory, '.config', TRUSTED_STAGING_POLICY_FILENAME);
}

function fail(message: string): never {
  throw new LocalStagingConfigurationError(message);
}

function readTextFile(
  filePath: string,
  label: string,
  maximumBytes: number,
): string {
  let stats;
  try {
    stats = statSync(filePath);
  } catch {
    fail(`${label} is missing or unreadable.`);
  }
  if (!stats.isFile()) {
    fail(`${label} must be a regular file.`);
  }
  if (stats.size > maximumBytes) {
    fail(`${label} is too large.`);
  }
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    fail(`${label} is missing or unreadable.`);
  }
}

function isInsideWorkspace(filePath: string, workspaceRoot: string): boolean {
  let resolvedFile: string;
  let resolvedWorkspace: string;
  try {
    resolvedFile = realpathSync(filePath);
    resolvedWorkspace = realpathSync(workspaceRoot);
  } catch {
    return true;
  }
  const offset = relative(resolvedWorkspace, resolvedFile);
  return offset === '' || (!offset.startsWith('..') && !isAbsolute(offset));
}

function assertOutsideWorkspace(
  filePath: string,
  workspaceRoot: string,
  label: string,
): void {
  if (!existsSync(filePath)) {
    fail(`${label} is missing or unreadable.`);
  }
  const lexicalOffset = relative(resolve(workspaceRoot), resolve(filePath));
  const lexicallyInside =
    lexicalOffset === '' ||
    (!lexicalOffset.startsWith('..') && !isAbsolute(lexicalOffset));
  let symlink = false;
  try {
    symlink = lstatSync(filePath).isSymbolicLink();
  } catch {
    fail(`${label} is missing or unreadable.`);
  }
  if (
    lexicallyInside ||
    symlink ||
    isInsideWorkspace(filePath, workspaceRoot)
  ) {
    fail(`${label} must be stored outside the workspace.`);
  }
}

function expandHomePath(value: string, homeDirectory: string): string {
  if (value === '~') {
    return resolve(homeDirectory);
  }
  if (value.startsWith('~/')) {
    return resolve(homeDirectory, value.slice(2));
  }
  return resolve(value);
}

function parseEnvValue(rawValue: string): string {
  const value = rawValue.trim();
  const quoted =
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"));
  if (quoted) {
    return value.slice(1, -1);
  }
  if (
    value.startsWith('"') ||
    value.startsWith("'") ||
    value.endsWith('"') ||
    value.endsWith("'")
  ) {
    fail('Staging local configuration file is malformed.');
  }
  return value;
}

function parseEnvEntry(line: string): {
  readonly key: string;
  readonly value: string;
} {
  const separator = line.indexOf('=');
  if (separator <= 0) {
    fail('Staging local configuration file is malformed.');
  }
  const key = line.slice(0, separator).trim();
  if (!/^[A-Z0-9_]+$/.test(key)) {
    fail('Staging local configuration file is malformed.');
  }
  const value = parseEnvValue(line.slice(separator + 1));
  if (key === 'GOOGLE_SERVICE_ACCOUNT_JSON') {
    fail(
      'Inline service account credentials are not allowed; configure GOOGLE_SERVICE_ACCOUNT_JSON_PATH instead.',
    );
  }
  if (!ALLOWED_CONFIG_KEYS.has(key)) {
    fail(`Unknown local staging setting: ${key}.`);
  }
  return { key, value };
}

function parseEnvFile(raw: string): Readonly<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    const { key, value } = parseEnvEntry(line);
    if (Object.prototype.hasOwnProperty.call(values, key)) {
      fail('Staging local configuration file contains duplicate settings.');
    }
    values[key] = value;
  }
  return values;
}

function requireSetting(
  values: Readonly<Record<string, string>>,
  key: (typeof REQUIRED_CONFIG_KEYS)[number],
): string {
  const value = values[key];
  if (value === undefined || value.trim() === '') {
    fail(`Staging local configuration is missing required setting: ${key}.`);
  }
  return value.trim();
}

function optionalSetting(
  values: Readonly<Record<string, string>>,
  key: (typeof OPTIONAL_CONFIG_KEYS)[number],
): string | undefined {
  const value = values[key]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

function assertSafeIdentifier(value: string, label: string): void {
  if (value.length === 0 || value.length > 300 || /\s/.test(value)) {
    fail(`${label} is invalid.`);
  }
}

function assertTextSetting(
  value: string,
  label: string,
  maximumLength: number,
): void {
  if (
    value.trim().length === 0 ||
    value.length > maximumLength ||
    /[\r\n]/.test(value)
  ) {
    fail(`${label} is invalid.`);
  }
}

function parseTrustedPolicy(raw: string): TrustedStagingPolicy {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail('Trusted staging policy file is malformed.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    fail('Trusted staging policy file is malformed.');
  }
  const record = parsed as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_TRUSTED_POLICY_KEYS.has(key)) {
      fail('Trusted staging policy file is malformed.');
    }
  }
  if (record['environment'] !== 'staging') {
    fail('Trusted staging policy must be for the staging environment.');
  }
  const serviceAccountEmail = record['serviceAccountEmail'];
  const projectId = record['projectId'];
  if (
    typeof serviceAccountEmail !== 'string' ||
    serviceAccountEmail.trim() === '' ||
    typeof projectId !== 'string' ||
    projectId.trim() === ''
  ) {
    fail('Trusted staging policy file is malformed.');
  }
  const readList = (key: string): readonly string[] => {
    const value = record[key];
    if (!Array.isArray(value) || value.length === 0) {
      fail('Trusted staging policy file is malformed.');
    }
    const entries: string[] = [];
    for (const entry of value) {
      if (
        typeof entry !== 'string' ||
        entry.trim() === '' ||
        entry.length > 500 ||
        /\s/.test(entry)
      ) {
        fail('Trusted staging policy file is malformed.');
      }
      entries.push(entry);
    }
    return entries;
  };
  return {
    environment: 'staging',
    serviceAccountEmail,
    projectId,
    spreadsheetIds: readList('spreadsheetIds'),
    schemaAssetFileIds: readList('schemaAssetFileIds'),
    schemaAssetFolderIds: readList('schemaAssetFolderIds'),
    assetsFolderIds: readList('assetsFolderIds'),
  };
}

function validateServiceAccountKey(
  keyPath: string,
  workspaceRoot: string,
): GoogleServiceAccount {
  assertOutsideWorkspace(keyPath, workspaceRoot, 'Staging service account key');
  if (process.platform !== 'win32') {
    let mode: number;
    try {
      mode = statSync(keyPath).mode;
    } catch {
      fail('Staging service account key file is missing or unreadable.');
    }
    if ((mode & 0o077) !== 0) {
      fail(
        'Staging service account key file permissions must be 0600 or stricter.',
      );
    }
  }
  const raw = readTextFile(
    keyPath,
    'Staging service account key file',
    MAX_SERVICE_ACCOUNT_KEY_BYTES,
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail('Staging service account key is malformed.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    fail('Staging service account key is malformed.');
  }
  const record = parsed as Record<string, unknown>;
  if (record['type'] !== 'service_account') {
    fail('Staging service account key must be a service-account credential.');
  }
  let account: GoogleServiceAccount;
  try {
    account = resolveGoogleServiceAccountJson(raw, 'staging', 'staging');
  } catch {
    fail('Staging service account key is malformed.');
  }
  if (
    account.projectId === undefined ||
    account.projectId.trim() === '' ||
    !/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(account.clientEmail)
  ) {
    fail('Staging service account key is malformed.');
  }
  try {
    signServiceAccountJwt(
      account,
      'https://www.googleapis.com/auth/spreadsheets.readonly',
    );
  } catch {
    fail('Staging service account private key is invalid.');
  }
  return account;
}

function assertStagingMode(values: Readonly<Record<string, string>>): void {
  if (requireSetting(values, 'FAMILY_QUEST_REPOSITORY') !== 'google-staging') {
    fail(
      'Staging local development requires FAMILY_QUEST_REPOSITORY=google-staging.',
    );
  }
  if (requireSetting(values, 'GOOGLE_SERVICE_ACCOUNT_ENV') !== 'staging') {
    fail(
      'Staging local development requires GOOGLE_SERVICE_ACCOUNT_ENV=staging.',
    );
  }
}

function parseServiceAccountKeyPath(
  values: Readonly<Record<string, string>>,
  homeDirectory: string,
): string {
  const rawKeyPath = requireSetting(values, 'GOOGLE_SERVICE_ACCOUNT_JSON_PATH');
  if (!isAbsolute(rawKeyPath) && !rawKeyPath.startsWith('~')) {
    fail(
      'Staging service account key path must be an absolute path outside the workspace.',
    );
  }
  return expandHomePath(rawKeyPath, homeDirectory);
}

function parseResourceSettings(values: Readonly<Record<string, string>>): {
  readonly spreadsheetId: string;
  readonly schemaAssetFileId: string;
  readonly schemaAssetFolderId: string;
  readonly assetsFolderId?: string;
  readonly expectedSchemaDigest?: string;
} {
  const spreadsheetId = requireSetting(values, 'FAMILY_QUEST_SPREADSHEET_ID');
  const schemaAssetFileId = requireSetting(
    values,
    'FAMILY_QUEST_SCHEMA_ASSET_FILE_ID',
  );
  const schemaAssetFolderId = requireSetting(
    values,
    'FAMILY_QUEST_SCHEMA_ASSET_FOLDER_ID',
  );
  assertSafeIdentifier(spreadsheetId, 'Staging spreadsheet identifier');
  assertSafeIdentifier(
    schemaAssetFileId,
    'Staging schema asset file identifier',
  );
  assertSafeIdentifier(
    schemaAssetFolderId,
    'Staging schema asset folder identifier',
  );
  const assetsFolderId = optionalSetting(
    values,
    'FAMILY_QUEST_ASSETS_FOLDER_ID',
  );
  if (assetsFolderId !== undefined) {
    assertSafeIdentifier(assetsFolderId, 'Staging assets folder identifier');
  }
  const expectedSchemaDigest = optionalSetting(
    values,
    'FAMILY_QUEST_EXPECTED_SCHEMA_DIGEST',
  );
  if (
    expectedSchemaDigest !== undefined &&
    expectedSchemaDigest !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST
  ) {
    fail(
      'Staging expected schema digest does not match the canonical contract.',
    );
  }
  return {
    spreadsheetId,
    schemaAssetFileId,
    schemaAssetFolderId,
    ...(assetsFolderId === undefined ? {} : { assetsFolderId }),
    ...(expectedSchemaDigest === undefined ? {} : { expectedSchemaDigest }),
  };
}

function parseLocalIdentity(
  values: Readonly<Record<string, string>>,
): LocalStagingIdentity {
  const provider = requireSetting(
    values,
    'FAMILY_QUEST_LOCAL_IDENTITY_PROVIDER',
  );
  if (!(IDENTITY_PROVIDERS as readonly string[]).includes(provider)) {
    fail('Staging local identity configuration is invalid.');
  }
  const subject = requireSetting(values, 'FAMILY_QUEST_LOCAL_IDENTITY_SUBJECT');
  const userDetails = requireSetting(
    values,
    'FAMILY_QUEST_LOCAL_IDENTITY_DETAILS',
  );
  assertTextSetting(subject, 'Staging local identity subject', 160);
  assertTextSetting(userDetails, 'Staging local identity details', 200);
  return {
    provider: provider as IdentityProvider,
    subject,
    userDetails,
  };
}

function parseLocalConfig(
  values: Readonly<Record<string, string>>,
  homeDirectory: string,
): LocalStagingConfig {
  assertStagingMode(values);
  const serviceAccountKeyPath = parseServiceAccountKeyPath(
    values,
    homeDirectory,
  );
  const resources = parseResourceSettings(values);
  return {
    repository: 'google-staging',
    environment: 'staging',
    ...resources,
    serviceAccountKeyPath,
    localIdentity: parseLocalIdentity(values),
  };
}

function loadTrustedPolicy(
  trustedPolicyPath: string,
  workspaceRoot: string,
): TrustedStagingPolicy {
  assertOutsideWorkspace(
    trustedPolicyPath,
    workspaceRoot,
    'Trusted staging policy',
  );
  return parseTrustedPolicy(
    readTextFile(
      trustedPolicyPath,
      'Trusted staging policy file',
      MAX_LOCAL_CONFIG_BYTES,
    ),
  );
}

function assertTrustedPolicyMatches(
  config: LocalStagingConfig,
  serviceAccount: GoogleServiceAccount,
  trustedPolicy: TrustedStagingPolicy,
): void {
  const matches =
    serviceAccount.clientEmail === trustedPolicy.serviceAccountEmail &&
    serviceAccount.projectId === trustedPolicy.projectId &&
    trustedPolicy.spreadsheetIds.includes(config.spreadsheetId) &&
    trustedPolicy.schemaAssetFileIds.includes(config.schemaAssetFileId) &&
    trustedPolicy.schemaAssetFolderIds.includes(config.schemaAssetFolderId) &&
    (config.assetsFolderId === undefined ||
      trustedPolicy.assetsFolderIds.includes(config.assetsFolderId));
  if (!matches) {
    fail('Staging configuration does not match the trusted staging policy.');
  }
}

export function loadLocalStagingConfiguration(
  options: LoadLocalStagingConfigurationOptions = {},
): LoadedLocalStagingConfiguration {
  const workspaceRoot = resolve(options.workspaceRoot ?? process.cwd());
  const homeDirectory = options.homeDirectory ?? homedir();
  const configPath = options.configPath
    ? resolve(workspaceRoot, options.configPath)
    : resolve(workspaceRoot, STAGING_LOCAL_CONFIG_FILE);
  const trustedPolicyPath = options.trustedPolicyPath
    ? resolve(options.trustedPolicyPath)
    : defaultTrustedStagingPolicyPath(homeDirectory);
  const config = parseLocalConfig(
    parseEnvFile(
      readTextFile(
        configPath,
        'Staging local configuration file',
        MAX_LOCAL_CONFIG_BYTES,
      ),
    ),
    homeDirectory,
  );
  const serviceAccount = validateServiceAccountKey(
    config.serviceAccountKeyPath,
    workspaceRoot,
  );
  const trustedPolicy = loadTrustedPolicy(trustedPolicyPath, workspaceRoot);
  assertTrustedPolicyMatches(config, serviceAccount, trustedPolicy);
  return {
    config,
    serviceAccount,
    trustedPolicy,
    configPath,
    trustedPolicyPath,
  };
}

export function formatLocalStagingStartupError(error: unknown): string {
  if (error instanceof LocalStagingConfigurationError) {
    return error.message;
  }
  return 'Family Quest staging startup failed; verify local configuration, credentials and staging resource targets.';
}
