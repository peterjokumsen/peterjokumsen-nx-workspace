import { generateKeyPairSync } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface TestStagingFixtureOptions {
  readonly identitySubject?: string;
  readonly identityProvider?: string;
  readonly spreadsheetId?: string;
  readonly schemaAssetFileId?: string;
  readonly schemaAssetFolderId?: string;
  readonly assetsFolderId?: string;
}

export interface TestStagingFixture {
  readonly root: string;
  readonly workspaceRoot: string;
  readonly homeDirectory: string;
  readonly configPath: string;
  readonly trustedPolicyPath: string;
  readonly keyPath: string;
  readonly serviceAccountEmail: string;
  readonly projectId: string;
  readonly privateKey: string;
  writeConfig(overrides: Readonly<Record<string, string | undefined>>): void;
  writeTrustPolicy(overrides: Readonly<Record<string, unknown>>): void;
  writeKey(raw: string, mode?: number): void;
  cleanup(): void;
}

let cachedPrivateKey: string | undefined;

function testPrivateKey(): string {
  if (cachedPrivateKey === undefined) {
    cachedPrivateKey = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    }).privateKey;
  }
  return cachedPrivateKey;
}

export const TEST_SERVICE_ACCOUNT_EMAIL =
  'family-quest-staging@example-staging.iam.gserviceaccount.com';
export const TEST_PROJECT_ID = 'family-quest-staging';
export const DEFAULT_SPREADSHEET_ID = 'staging-spreadsheet-id';
export const DEFAULT_SCHEMA_FILE_ID = 'staging-schema-file-id';
export const DEFAULT_SCHEMA_FOLDER_ID = 'staging-schema-folder-id';
export const DEFAULT_ASSETS_FOLDER_ID = 'staging-assets-folder-id';

export function createStagingFixture(
  options: TestStagingFixtureOptions = {},
): TestStagingFixture {
  const root = mkdtempSync(join(tmpdir(), 'fq-staging-fixture-'));
  const workspaceRoot = join(root, 'workspace');
  const homeDirectory = join(root, 'home');
  mkdirSync(workspaceRoot, { recursive: true });
  mkdirSync(homeDirectory, { recursive: true });
  const configPath = join(workspaceRoot, '.env.local');
  const trustedPolicyPath = join(root, 'trusted', 'staging-trust.json');
  mkdirSync(join(root, 'trusted'), { recursive: true });
  const keyPath = join(root, 'staging-service-account.json');
  const identityProvider = options.identityProvider ?? 'github';
  const identitySubject = options.identitySubject ?? 'synthetic-robin';
  const spreadsheetId = options.spreadsheetId ?? DEFAULT_SPREADSHEET_ID;
  const schemaAssetFileId = options.schemaAssetFileId ?? DEFAULT_SCHEMA_FILE_ID;
  const schemaAssetFolderId =
    options.schemaAssetFolderId ?? DEFAULT_SCHEMA_FOLDER_ID;
  const assetsFolderId = options.assetsFolderId ?? DEFAULT_ASSETS_FOLDER_ID;
  const privateKey = testPrivateKey();

  const defaultConfig: Record<string, string | undefined> = {
    FAMILY_QUEST_REPOSITORY: 'google-staging',
    GOOGLE_SERVICE_ACCOUNT_ENV: 'staging',
    GOOGLE_SERVICE_ACCOUNT_JSON_PATH: keyPath,
    FAMILY_QUEST_SPREADSHEET_ID: spreadsheetId,
    FAMILY_QUEST_SCHEMA_ASSET_FILE_ID: schemaAssetFileId,
    FAMILY_QUEST_SCHEMA_ASSET_FOLDER_ID: schemaAssetFolderId,
    FAMILY_QUEST_ASSETS_FOLDER_ID: assetsFolderId,
    FAMILY_QUEST_LOCAL_IDENTITY_PROVIDER: identityProvider,
    FAMILY_QUEST_LOCAL_IDENTITY_SUBJECT: identitySubject,
    FAMILY_QUEST_LOCAL_IDENTITY_DETAILS: 'Local Staging Preview',
  };

  const writeConfig = (
    overrides: Readonly<Record<string, string | undefined>>,
  ): void => {
    const values = { ...defaultConfig, ...overrides };
    const lines = [
      '# Synthetic test staging configuration',
      ...Object.entries(values)
        .filter((entry): entry is [string, string] => entry[1] !== undefined)
        .map(([key, value]) => `${key}=${value}`),
      '',
    ];
    writeFileSync(configPath, lines.join('\n'));
  };
  const defaultPolicy: Record<string, unknown> = {
    environment: 'staging',
    serviceAccountEmail: TEST_SERVICE_ACCOUNT_EMAIL,
    projectId: TEST_PROJECT_ID,
    spreadsheetIds: [spreadsheetId],
    schemaAssetFileIds: [schemaAssetFileId],
    schemaAssetFolderIds: [schemaAssetFolderId],
    assetsFolderIds: [assetsFolderId],
  };
  const writeTrustPolicy = (
    overrides: Readonly<Record<string, unknown>>,
  ): void => {
    writeFileSync(
      trustedPolicyPath,
      `${JSON.stringify({ ...defaultPolicy, ...overrides }, null, 2)}\n`,
    );
  };
  const writeKey = (raw: string, mode = 0o600): void => {
    writeFileSync(keyPath, raw);
    if (process.platform !== 'win32') {
      chmodSync(keyPath, mode);
    }
  };

  writeKey(
    JSON.stringify({
      type: 'service_account',
      client_email: TEST_SERVICE_ACCOUNT_EMAIL,
      project_id: TEST_PROJECT_ID,
      private_key: privateKey,
    }),
    0o600,
  );
  writeTrustPolicy({});
  writeConfig({});

  return {
    root,
    workspaceRoot,
    homeDirectory,
    configPath,
    trustedPolicyPath,
    keyPath,
    serviceAccountEmail: TEST_SERVICE_ACCOUNT_EMAIL,
    projectId: TEST_PROJECT_ID,
    privateKey,
    writeConfig,
    writeTrustPolicy,
    writeKey,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
