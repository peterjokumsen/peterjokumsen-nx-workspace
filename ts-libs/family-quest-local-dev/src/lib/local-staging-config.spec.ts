import { chmodSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createStagingFixture,
  DEFAULT_SCHEMA_FILE_ID,
  DEFAULT_SPREADSHEET_ID,
  TEST_PROJECT_ID,
  TEST_SERVICE_ACCOUNT_EMAIL,
  type TestStagingFixture,
} from '../test-support/local-staging-fixture';
import {
  formatLocalStagingStartupError,
  loadLocalStagingConfiguration,
  LocalStagingConfigurationError,
  type LoadedLocalStagingConfiguration,
} from './local-staging-config';

function loadFixture(
  fixture: TestStagingFixture,
): LoadedLocalStagingConfiguration {
  return loadLocalStagingConfiguration({
    workspaceRoot: fixture.workspaceRoot,
    homeDirectory: fixture.homeDirectory,
    configPath: fixture.configPath,
    trustedPolicyPath: fixture.trustedPolicyPath,
  });
}

function expectSafeFailure(
  action: () => unknown,
  fixture: TestStagingFixture,
  pattern: RegExp,
): void {
  let caught: unknown;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(LocalStagingConfigurationError);
  const message = (caught as Error).message;
  expect(message).toMatch(pattern);
  expect(message).not.toContain(fixture.privateKey);
  expect(message).not.toContain(fixture.serviceAccountEmail);
  expect(message).not.toContain(TEST_PROJECT_ID);
  expect(message).not.toContain(DEFAULT_SPREADSHEET_ID);
  expect(message).not.toContain(DEFAULT_SCHEMA_FILE_ID);
  expect(message).not.toContain('PRIVATE KEY');
}

describe('local staging configuration validation', () => {
  let fixture: TestStagingFixture;

  beforeEach(() => {
    fixture = createStagingFixture();
  });

  afterEach(() => {
    fixture.cleanup();
  });

  it('loads explicit staging configuration without embedding key material', () => {
    const loaded = loadFixture(fixture);
    expect(loaded.config).toEqual({
      repository: 'google-staging',
      environment: 'staging',
      spreadsheetId: DEFAULT_SPREADSHEET_ID,
      schemaAssetFileId: DEFAULT_SCHEMA_FILE_ID,
      schemaAssetFolderId: 'staging-schema-folder-id',
      assetsFolderId: 'staging-assets-folder-id',
      serviceAccountKeyPath: fixture.keyPath,
      localIdentity: {
        provider: 'github',
        subject: 'synthetic-robin',
        userDetails: 'Local Staging Preview',
      },
    });
    expect(loaded.serviceAccount.clientEmail).toBe(TEST_SERVICE_ACCOUNT_EMAIL);
    expect(loaded.serviceAccount.projectId).toBe(TEST_PROJECT_ID);
    expect(loaded.trustedPolicy.environment).toBe('staging');
    expect(JSON.stringify(loaded.config)).not.toContain('private_key');
  });

  it('fails closed for missing or malformed configuration files', () => {
    rmSync(fixture.configPath);
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /missing or unreadable/,
    );

    writeFileSync(fixture.configPath, 'not-an-assignment\n');
    expectSafeFailure(() => loadFixture(fixture), fixture, /malformed/);

    writeFileSync(
      fixture.configPath,
      [
        'FAMILY_QUEST_REPOSITORY=google-staging',
        'FAMILY_QUEST_REPOSITORY=google-staging',
      ].join('\n'),
    );
    expectSafeFailure(() => loadFixture(fixture), fixture, /duplicate/);

    fixture.writeConfig({ UNKNOWN_SETTING: 'value' });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /Unknown local staging setting/,
    );
  });

  it('rejects inline credentials and missing required settings', () => {
    fixture.writeConfig({
      GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        type: 'service_account',
        private_key: 'synthetic-secret',
      }),
    });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /Inline service account credentials are not allowed/,
    );

    const raw = [
      'FAMILY_QUEST_REPOSITORY=google-staging',
      'GOOGLE_SERVICE_ACCOUNT_ENV=staging',
    ].join('\n');
    writeFileSync(fixture.configPath, raw);
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /missing required setting/,
    );
  });

  it('rejects production, mock and wrong-environment selections', () => {
    fixture.writeConfig({ FAMILY_QUEST_REPOSITORY: 'google-production' });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /GOOGLE_SERVICE_ACCOUNT_ENV|google-staging/,
    );

    fixture.writeConfig({ FAMILY_QUEST_REPOSITORY: 'mock' });
    expectSafeFailure(() => loadFixture(fixture), fixture, /google-staging/);

    fixture.writeConfig({ GOOGLE_SERVICE_ACCOUNT_ENV: 'production' });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /GOOGLE_SERVICE_ACCOUNT_ENV=staging/,
    );

    fixture.writeConfig({
      FAMILY_QUEST_EXPECTED_SCHEMA_DIGEST: '0'.repeat(64),
    });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /canonical contract/,
    );
  });

  it('requires a readable service-account key outside the worktree with restricted permissions', () => {
    fixture.writeConfig({
      GOOGLE_SERVICE_ACCOUNT_JSON_PATH: join(
        fixture.workspaceRoot,
        'staging-key.json',
      ),
    });
    writeFileSync(join(fixture.workspaceRoot, 'staging-key.json'), '{}');
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /outside the workspace/,
    );

    const keyLink = join(fixture.root, 'key-link.json');
    symlinkSync(fixture.keyPath, keyLink);
    fixture.writeConfig({ GOOGLE_SERVICE_ACCOUNT_JSON_PATH: keyLink });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /outside the workspace/,
    );
    fixture.writeConfig({});

    chmodSync(fixture.keyPath, 0o644);
    expectSafeFailure(() => loadFixture(fixture), fixture, /0600 or stricter/);

    chmodSync(fixture.keyPath, 0o600);
    rmSync(fixture.keyPath);
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /missing or unreadable/,
    );

    fixture.writeKey('{not-json', 0o600);
    expectSafeFailure(() => loadFixture(fixture), fixture, /malformed/);

    fixture.writeKey(
      JSON.stringify({
        type: 'authorized_user',
        client_email: TEST_SERVICE_ACCOUNT_EMAIL,
        project_id: TEST_PROJECT_ID,
        private_key: fixture.privateKey,
      }),
      0o600,
    );
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /service-account credential/,
    );

    fixture.writeKey(
      JSON.stringify({
        type: 'service_account',
        client_email: TEST_SERVICE_ACCOUNT_EMAIL,
        project_id: TEST_PROJECT_ID,
        private_key: 'not-a-private-key',
      }),
      0o600,
    );
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /private key is invalid/,
    );
  });

  it('requires a trusted staging policy that pins identity and resource targets', () => {
    rmSync(fixture.trustedPolicyPath);
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /Trusted staging policy/,
    );

    writeFileSync(fixture.trustedPolicyPath, '{broken');
    expectSafeFailure(() => loadFixture(fixture), fixture, /malformed/);

    fixture.writeTrustPolicy({ environment: 'production' });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /staging environment/,
    );

    fixture.writeTrustPolicy({});
    fixture.writeConfig({
      FAMILY_QUEST_SPREADSHEET_ID: 'untrusted-spreadsheet-id',
    });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /does not match the trusted staging policy/,
    );

    fixture.writeConfig({
      FAMILY_QUEST_SPREADSHEET_ID: DEFAULT_SPREADSHEET_ID,
      FAMILY_QUEST_ASSETS_FOLDER_ID: 'untrusted-assets-folder',
    });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /does not match the trusted staging policy/,
    );

    fixture.writeConfig({});
    fixture.writeKey(
      JSON.stringify({
        type: 'service_account',
        client_email: 'production-sa@example-prod.iam.gserviceaccount.com',
        project_id: TEST_PROJECT_ID,
        private_key: fixture.privateKey,
      }),
      0o600,
    );
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /does not match the trusted staging policy/,
    );

    fixture.writeKey(
      JSON.stringify({
        type: 'service_account',
        client_email: TEST_SERVICE_ACCOUNT_EMAIL,
        project_id: 'production-project',
        private_key: fixture.privateKey,
      }),
      0o600,
    );
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /does not match the trusted staging policy/,
    );
  });

  it('validates optional assets and local identity settings', () => {
    fixture.writeTrustPolicy({
      assetsFolderIds: [fixture.root.split('/').at(-1)],
    });
    fixture.writeConfig({ FAMILY_QUEST_ASSETS_FOLDER_ID: 'trusted-assets' });
    fixture.writeTrustPolicy({
      assetsFolderIds: ['trusted-assets'],
    });
    expect(loadFixture(fixture).config.assetsFolderId).toBe('trusted-assets');

    fixture.writeConfig({ FAMILY_QUEST_ASSETS_FOLDER_ID: '' });
    expect(loadFixture(fixture).config.assetsFolderId).toBeUndefined();

    fixture.writeConfig({ FAMILY_QUEST_LOCAL_IDENTITY_PROVIDER: 'google' });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /local identity configuration is invalid/,
    );

    fixture.writeConfig({
      FAMILY_QUEST_LOCAL_IDENTITY_SUBJECT: 'x'.repeat(161),
    });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /local identity subject is invalid/,
    );
  });

  it('rejects malformed file shapes, unsafe identifiers and malformed policy/key entries', () => {
    writeFileSync(fixture.configPath, '=missing-key\n');
    expectSafeFailure(() => loadFixture(fixture), fixture, /malformed/);

    writeFileSync(
      fixture.configPath,
      'FAMILY_QUEST_REPOSITORY="unterminated\n',
    );
    expectSafeFailure(() => loadFixture(fixture), fixture, /malformed/);

    writeFileSync(fixture.configPath, '# comment only\n');
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /missing required setting/,
    );

    fixture.writeConfig({
      GOOGLE_SERVICE_ACCOUNT_JSON_PATH: 'relative/key.json',
    });
    expectSafeFailure(() => loadFixture(fixture), fixture, /absolute path/);

    fixture.writeConfig({ FAMILY_QUEST_SPREADSHEET_ID: 'bad id' });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /spreadsheet identifier is invalid/,
    );

    fixture.writeConfig({});
    writeFileSync(fixture.trustedPolicyPath, '[]');
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /policy file is malformed/,
    );

    fixture.writeTrustPolicy({ extra: true });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /policy file is malformed/,
    );

    fixture.writeTrustPolicy({ schemaAssetFileIds: [] });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /policy file is malformed/,
    );

    fixture.writeTrustPolicy({ spreadsheetIds: 'not-an-array' });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /policy file is malformed/,
    );

    fixture.writeTrustPolicy({ spreadsheetIds: ['bad id'] });
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /policy file is malformed/,
    );

    fixture.writeTrustPolicy({});
    fixture.writeKey('null', 0o600);
    expectSafeFailure(() => loadFixture(fixture), fixture, /malformed/);

    fixture.writeKey(
      JSON.stringify({
        type: 'service_account',
        project_id: TEST_PROJECT_ID,
        private_key: fixture.privateKey,
      }),
      0o600,
    );
    expectSafeFailure(() => loadFixture(fixture), fixture, /malformed/);

    fixture.writeKey(
      JSON.stringify({
        type: 'service_account',
        client_email: TEST_SERVICE_ACCOUNT_EMAIL,
        project_id: TEST_PROJECT_ID,
      }),
      0o600,
    );
    expectSafeFailure(() => loadFixture(fixture), fixture, /malformed/);

    rmSync(fixture.configPath);
    expectSafeFailure(
      () => loadFixture(fixture),
      fixture,
      /missing or unreadable/,
    );
  });

  it('formats unexpected startup failures without secret details', () => {
    expect(
      formatLocalStagingStartupError(new Error('SECRET_STACK_DETAIL')),
    ).toBe(
      'Family Quest staging startup failed; verify local configuration, credentials and staging resource targets.',
    );
    expect(
      formatLocalStagingStartupError(
        new LocalStagingConfigurationError('Safe configuration message.'),
      ),
    ).toBe('Safe configuration message.');
  });
});
