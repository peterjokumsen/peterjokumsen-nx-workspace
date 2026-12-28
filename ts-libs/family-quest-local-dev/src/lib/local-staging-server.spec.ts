import { encodeSwaClientPrincipal } from '@peterjokumsen/family-quest/api';
import {
  parseIsoDateTime,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_MEMBERS,
} from '@peterjokumsen/family-quest/domain';
import {
  encodeAssetRowV2,
  encodeCharacterRowV2,
  encodeMemberRowV2,
  encodeQuestRowV2,
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  FAMILY_QUEST_V2_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_NAMES,
  FamilyQuestRuntimeConfigurationError,
  GoogleDriveHttpTransport,
  GoogleSheetsHttpTransport,
  loadCanonicalFamilyQuestSchemaContract,
  sha256Hex,
  type FamilyQuestV2SheetName,
} from '@peterjokumsen/family-quest/sheets';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  createStagingFixture,
  DEFAULT_ASSETS_FOLDER_ID,
  DEFAULT_SCHEMA_FILE_ID,
  DEFAULT_SCHEMA_FOLDER_ID,
  DEFAULT_SPREADSHEET_ID,
  TEST_PROJECT_ID,
  TEST_SERVICE_ACCOUNT_EMAIL,
  type TestStagingFixture,
} from '../test-support/local-staging-fixture';
import {
  loadLocalStagingConfiguration,
  LocalStagingConfigurationError,
} from './local-staging-config';
import {
  buildVerificationStartupFailure,
  createLocalStagingHttpServer,
  createLocalStagingRuntime,
  formatStartupFailure,
  formatVerificationStartupFailure,
  GOOGLE_DRIVE_READONLY_SCOPE,
  GOOGLE_SHEETS_READONLY_SCOPE,
  isLoopbackAddress,
  isLoopbackHost,
  LocalStagingStartupError,
  startLocalStagingServer,
  type StartedLocalStagingServer,
} from './local-staging-server';

const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const ASSET_BYTES = new TextEncoder().encode('synthetic staging cover bytes');
const ASSET_SHA256 = sha256Hex(ASSET_BYTES);
const ASSET_FILE_ID = 'drive-asset-1';
const TOKEN_HOST = 'oauth2.googleapis.com';
const DRIVE_HOST = 'www.googleapis.com';
const SHEETS_HOST = 'sheets.googleapis.com';

function createTables(): Record<FamilyQuestV2SheetName, string[][]> {
  const tables = Object.fromEntries(
    FAMILY_QUEST_V2_SHEET_NAMES.map((name) => [
      name,
      [[...FAMILY_QUEST_V2_SHEET_HEADERS[name]]],
    ]),
  ) as Record<FamilyQuestV2SheetName, string[][]>;
  tables.Meta.push(
    ['schemaVersion', '2'],
    ['layoutName', 'family-quest'],
    ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
    ['initializedAt', T0],
  );
  for (const member of SYNTHETIC_MEMBERS) {
    tables.Members.push(
      encodeMemberRowV2({
        member,
        identity: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id],
      }),
    );
  }
  for (const character of SYNTHETIC_CHARACTERS) {
    tables.Characters.push(encodeCharacterRowV2({ ...character, revision: 1 }));
  }
  tables.Quests.push(encodeQuestRowV2(SYNTHETIC_FAMILY_QUESTS[0]));
  tables.Assets.push(
    encodeAssetRowV2({
      id: 'asset-staging-cover',
      entityType: 'quest',
      entityId: SYNTHETIC_FAMILY_QUESTS[0].id,
      purpose: 'cover',
      style: 'rpg',
      theme: 'any',
      driveFileId: ASSET_FILE_ID,
      version: 1,
      altText: 'Synthetic staging cover',
      sortOrder: 0,
      enabled: true,
      fileName: 'cover.png',
      folder: DEFAULT_ASSETS_FOLDER_ID,
      sha256: ASSET_SHA256,
      ownerMemberId: SYNTHETIC_MEMBERS[0].id,
      kind: 'image',
      mediaType: 'image/png',
      byteSize: ASSET_BYTES.byteLength,
      storageProvider: 'google-drive',
      visibility: 'private',
      createdAt: T0,
    }),
  );
  return tables;
}

interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly hostname: string;
}

interface FakeGoogleState {
  tables: Record<FamilyQuestV2SheetName, string[][]>;
  readonly calls: RecordedCall[];
  readonly tokenScopes: string[];
  failSheetsRead: boolean;
  failToken: boolean;
  schemaRaw: string;
}

function createFakeGoogleFetch(state: FakeGoogleState): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(rawUrl);
    const method = (init?.method ?? 'GET').toUpperCase();
    state.calls.push({ url: rawUrl, method, hostname: url.hostname });

    if (url.hostname === TOKEN_HOST) {
      if (state.failToken) {
        return new Response('token endpoint unavailable', { status: 503 });
      }
      const body = String(init?.body ?? '');
      const assertion = new URLSearchParams(body).get('assertion');
      if (assertion === null) {
        return new Response('missing assertion', { status: 400 });
      }
      const payload = assertion.split('.')[1] as string;
      const claims = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      ) as { scope?: string };
      if (typeof claims.scope !== 'string') {
        return new Response('missing scope', { status: 400 });
      }
      state.tokenScopes.push(claims.scope);
      return new Response(
        JSON.stringify({
          access_token: `synthetic-token-${state.tokenScopes.length}`,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.hostname === DRIVE_HOST) {
      const fileId = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
      if (fileId === DEFAULT_SCHEMA_FILE_ID) {
        if (url.searchParams.get('alt') === 'media') {
          return new Response(state.schemaRaw, { status: 200 });
        }
        return new Response(
          JSON.stringify({
            id: DEFAULT_SCHEMA_FILE_ID,
            name: 'schema.json',
            mimeType: 'application/json',
            parents: [DEFAULT_SCHEMA_FOLDER_ID],
            trashed: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (fileId === ASSET_FILE_ID) {
        if (url.searchParams.get('alt') === 'media') {
          return new Response(Buffer.from(ASSET_BYTES), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            id: ASSET_FILE_ID,
            name: 'cover.png',
            mimeType: 'image/png',
            parents: [DEFAULT_ASSETS_FOLDER_ID],
            trashed: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('drive file not found', { status: 404 });
    }

    if (url.hostname === SHEETS_HOST) {
      const spreadsheetId = decodeURIComponent(
        url.pathname.split('/')[3] ?? '',
      );
      if (spreadsheetId !== DEFAULT_SPREADSHEET_ID) {
        return new Response('spreadsheet not found', { status: 404 });
      }
      if (method !== 'GET') {
        return new Response('unexpected write request', { status: 500 });
      }
      if (state.failSheetsRead) {
        return new Response('upstream unavailable', { status: 503 });
      }
      if (url.pathname.endsWith('/values:batchGet')) {
        const ranges = url.searchParams.getAll('ranges');
        return new Response(
          JSON.stringify({
            valueRanges: ranges.map((range) => ({
              range,
              values: state.tables[range as FamilyQuestV2SheetName] ?? [],
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          spreadsheetId: DEFAULT_SPREADSHEET_ID,
          properties: { title: 'Synthetic Staging Family Quest' },
          sheets: FAMILY_QUEST_V2_SHEET_NAMES.map((title, index) => ({
            properties: {
              sheetId: index,
              title,
              gridProperties: { rowCount: 100, columnCount: 30 },
            },
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    throw new Error(`Unexpected fake Google request: ${method} ${rawUrl}`);
  }) as typeof fetch;
}

function createFakeGoogle(
  options: {
    readonly tables?: Record<FamilyQuestV2SheetName, string[][]>;
  } = {},
) {
  const state: FakeGoogleState = {
    tables: options.tables ?? createTables(),
    calls: [],
    tokenScopes: [],
    failSheetsRead: false,
    failToken: false,
    schemaRaw: loadCanonicalFamilyQuestSchemaContract().raw,
  };
  return { state, fetchImpl: createFakeGoogleFetch(state) };
}

async function startServer(
  fixture: TestStagingFixture,
  fake: { readonly state: FakeGoogleState; readonly fetchImpl: typeof fetch },
): Promise<StartedLocalStagingServer> {
  return startLocalStagingServer({
    workspaceRoot: fixture.workspaceRoot,
    homeDirectory: fixture.homeDirectory,
    configPath: fixture.configPath,
    trustedPolicyPath: fixture.trustedPolicyPath,
    fetchImpl: fake.fetchImpl,
    host: '127.0.0.1',
    port: 0,
  });
}

function decodeJson<T = Record<string, unknown>>(
  response: Response,
): Promise<T> {
  return response.json() as Promise<T>;
}

describe('local staging backend runtime', () => {
  const fixtures: TestStagingFixture[] = [];
  const servers: StartedLocalStagingServer[] = [];

  function fixture(
    options?: Parameters<typeof createStagingFixture>[0],
  ): TestStagingFixture {
    const created = createStagingFixture(options);
    fixtures.push(created);
    return created;
  }

  async function server(
    targetFixture: TestStagingFixture,
    fake: ReturnType<typeof createFakeGoogle>,
  ): Promise<StartedLocalStagingServer> {
    const started = await startServer(targetFixture, fake);
    servers.push(started);
    return started;
  }

  afterEach(async () => {
    await Promise.all(
      servers
        .splice(0)
        .map((started) => started.close().catch(() => undefined)),
    );
    for (const created of fixtures.splice(0)) {
      created.cleanup();
    }
  });

  it('selects actual Google adapters with read-only scopes, verifies assets and serves read-only API data', async () => {
    const targetFixture = fixture();
    const fake = createFakeGoogle();
    const started = await server(targetFixture, fake);

    expect(started.sheetsTransport).toBeInstanceOf(GoogleSheetsHttpTransport);
    expect(started.driveTransport).toBeInstanceOf(GoogleDriveHttpTransport);
    expect(fake.state.tokenScopes.sort()).toEqual(
      [GOOGLE_DRIVE_READONLY_SCOPE, GOOGLE_SHEETS_READONLY_SCOPE].sort(),
    );
    expect(
      fake.state.calls.some(
        (call) =>
          call.url.includes(`/drive/v3/files/${ASSET_FILE_ID}`) &&
          call.url.includes('alt=media'),
      ),
    ).toBe(true);

    const health = await fetch(`${started.url}/healthz`);
    expect(health.status).toBe(200);
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(await decodeJson(health)).toMatchObject({
      status: 'ok',
      mode: 'staging',
      repository: 'google-staging',
      writeMode: 'read-only',
    });

    const quests = await fetch(`${started.url}/api/quests`, {
      headers: {
        'x-ms-client-principal': encodeSwaClientPrincipal({
          identityProvider: 'github',
          userId: 'synthetic-rowan',
          userDetails: 'Forged header',
          userRoles: ['admin'],
        }),
      },
    });
    expect(quests.status).toBe(200);
    const questBody = await decodeJson<{
      quests: readonly { id: string }[];
    }>(quests);
    expect(questBody.quests.map((quest) => quest.id)).toEqual([
      SYNTHETIC_FAMILY_QUESTS[0].id,
    ]);
    expect(
      fake.state.calls.filter(
        (call) => call.hostname === SHEETS_HOST && call.method !== 'GET',
      ),
    ).toEqual([]);
  });

  it('injects the configured local identity server-side and enforces existing authorization', async () => {
    const targetFixture = fixture({ identitySubject: 'synthetic-rowan' });
    const fake = createFakeGoogle();
    const started = await server(targetFixture, fake);

    const forgedAdminHeader = encodeSwaClientPrincipal({
      identityProvider: 'github',
      userId: 'synthetic-robin',
      userDetails: 'Forged admin',
      userRoles: ['admin'],
    });
    const me = await fetch(`${started.url}/api/me`, {
      headers: { 'x-ms-client-principal': forgedAdminHeader },
    });
    expect(me.status).toBe(200);
    expect(await decodeJson(me)).toMatchObject({
      member: { id: 'member-rowan', role: 'member' },
    });

    const invitations = await fetch(`${started.url}/api/invitations`, {
      headers: { 'x-ms-client-principal': forgedAdminHeader },
    });
    expect(invitations.status).toBe(403);
    expect(await decodeJson(invitations)).toMatchObject({
      error: { code: 'forbidden' },
    });
  });

  it('denies identities absent from the staging member sheet', async () => {
    const targetFixture = fixture({ identitySubject: 'synthetic-unknown' });
    const fake = createFakeGoogle();
    const started = await server(targetFixture, fake);

    const response = await fetch(`${started.url}/api/quests`);
    expect(response.status).toBe(401);
    expect(await decodeJson(response)).toMatchObject({
      error: { code: 'unauthenticated' },
    });
  });

  it('keeps staging mutations fail-closed with no serializer and no Sheets writes', async () => {
    const targetFixture = fixture();
    const fake = createFakeGoogle();
    const started = await server(targetFixture, fake);
    const writesBefore = fake.state.calls.filter(
      (call) => call.hostname === SHEETS_HOST && call.method !== 'GET',
    ).length;

    const response = await fetch(`${started.url}/api/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'staging-readonly-1',
        recipientLabel: 'Synthetic Recipient',
        recipientIdentityProvider: 'github',
        recipientIdentitySubject: 'synthetic-new-member',
        expiresAt: '2030-01-01T00:00:00.000Z',
      }),
    });
    expect(response.status).toBe(403);
    expect(JSON.stringify(await decodeJson(response))).toContain('serializer');
    expect(
      fake.state.calls.filter(
        (call) => call.hostname === SHEETS_HOST && call.method !== 'GET',
      ),
    ).toHaveLength(writesBefore);
  });

  it('returns a generic HTTP 500 for live provider failures without mock fallback', async () => {
    const targetFixture = fixture();
    const fake = createFakeGoogle();
    const started = await server(targetFixture, fake);

    fake.state.failSheetsRead = true;
    const response = await fetch(`${started.url}/api/quests`);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      error: {
        code: 'internal-error',
        status: 500,
        message: 'An unexpected server error occurred.',
      },
    });
    for (const sensitive of [
      TEST_SERVICE_ACCOUNT_EMAIL,
      TEST_PROJECT_ID,
      DEFAULT_SPREADSHEET_ID,
      DEFAULT_SCHEMA_FILE_ID,
      ASSET_FILE_ID,
      'upstream unavailable',
      'synthetic-robin',
    ]) {
      expect(text).not.toContain(sensitive);
    }
    expect(text).not.toContain('Lantern of Ember Hollow');
  });

  it('fails closed at startup for incompatible or legacy staging schema without leaking secrets', async () => {
    const targetFixture = fixture();
    const tables = createTables();
    delete (tables as Partial<Record<FamilyQuestV2SheetName, string[][]>>).Meta;
    const fake = createFakeGoogle({ tables });

    let caught: unknown;
    try {
      await startServer(targetFixture, fake);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LocalStagingStartupError);
    const message = (caught as Error).message;
    expect(message).toMatch(/failed startup verification/);
    expect(message).toMatch(/incompatible with the target v2 schema contract/);
    expect(message).toMatch(/legacy 17-tab/);
    expect(message).toMatch(/No migration or data changes were attempted/);
    for (const sensitive of [
      TEST_SERVICE_ACCOUNT_EMAIL,
      TEST_PROJECT_ID,
      DEFAULT_SPREADSHEET_ID,
      DEFAULT_SCHEMA_FILE_ID,
      ASSET_FILE_ID,
      targetFixture.privateKey,
    ]) {
      expect(message).not.toContain(sensitive);
    }
  });

  it('fails closed at startup when credential exchange fails', async () => {
    const targetFixture = fixture();
    const fake = createFakeGoogle();
    fake.state.failToken = true;

    await expect(startServer(targetFixture, fake)).rejects.toThrow(
      /credential validity\/revocation/,
    );
  });

  it('adds safe detected layout details only for spreadsheet-schema failures', async () => {
    const legacyReport = {
      layout: 'legacy-live-17-tab' as const,
      schemaVersion: null,
      layoutName: null,
      tabs: {
        observed: ['Members'],
        missing: [],
        unexpected: ['LegacyOnly'],
      },
      headerIssues: [
        {
          sheet: 'Members',
          kind: 'missing-column' as const,
          missingColumns: ['identityProvider'],
        },
      ],
      meta: {
        schemaVersion: null,
        layoutName: null,
        schemaDigest: null,
        initializedAt: null,
        issues: ['missing'],
      },
    };
    const legacyMessage = await buildVerificationStartupFailure(
      new FamilyQuestRuntimeConfigurationError('spreadsheet-schema'),
      { detectLayout: async () => legacyReport },
    );
    expect(legacyMessage).toContain(
      'Detected spreadsheet layout: legacy-live-17-tab.',
    );
    expect(legacyMessage).toContain('Unexpected tabs: LegacyOnly.');
    expect(legacyMessage).toContain('Meta issues: missing.');
    expect(legacyMessage).toContain('Header issues on: Members.');
    expect(legacyMessage).not.toContain(DEFAULT_SPREADSHEET_ID);

    const targetReport = {
      ...legacyReport,
      layout: 'target-v2' as const,
      tabs: { observed: [], missing: [], unexpected: [] },
      headerIssues: [],
      meta: {
        ...legacyReport.meta,
        issues: [],
      },
    };
    await expect(
      buildVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('spreadsheet-schema'),
        { detectLayout: async () => targetReport },
      ),
    ).resolves.toContain(
      'Target v2 tabs and headers matched; failure is in Meta, row or relationship validation (values redacted).',
    );

    await expect(
      buildVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('spreadsheet-schema'),
        {
          detectLayout: async () => {
            throw new Error('provider detail');
          },
        },
      ),
    ).resolves.toBe(
      formatVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('spreadsheet-schema'),
      ),
    );

    await expect(
      buildVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('provider'),
        { detectLayout: async () => legacyReport },
      ),
    ).resolves.toBe(
      formatVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('provider'),
      ),
    );
  });

  it('maps each runtime verification failure stage to safe actionable startup guidance', () => {
    const cases = [
      ['schema-mirror', /environment-local Drive schema\.json mirror/],
      ['spreadsheet-metadata', /spreadsheet metadata/],
      ['spreadsheet-schema', /incompatible with the target v2 schema contract/],
      ['enabled-assets', /enabled Drive assets/],
      ['provider', /credential validity\/revocation/],
      ['configuration', /runtime configuration is invalid/],
    ] as const;
    for (const [stage, pattern] of cases) {
      const message = formatVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError(stage),
      );
      expect(message).toMatch(/failed startup verification/);
      expect(message).toMatch(pattern);
      expect(message).not.toContain('iam.gserviceaccount.com');
      expect(message).not.toContain(DEFAULT_SPREADSHEET_ID);
    }
    expect(
      formatVerificationStartupFailure(new Error('secret provider body')),
    ).toMatch(/failed startup verification/);
    expect(
      formatStartupFailure(
        new FamilyQuestRuntimeConfigurationError('spreadsheet-schema'),
      ),
    ).toMatch(/incompatible with the target v2 schema contract/);
  });

  it('rejects non-loopback bind hosts and identifies loopback addresses', async () => {
    const targetFixture = fixture();
    const fake = createFakeGoogle();
    const loadedConfig = loadLocalStagingConfiguration({
      workspaceRoot: targetFixture.workspaceRoot,
      homeDirectory: targetFixture.homeDirectory,
      configPath: targetFixture.configPath,
      trustedPolicyPath: targetFixture.trustedPolicyPath,
    });
    const runtime = createLocalStagingRuntime({
      loadedConfig,
      fetchImpl: fake.fetchImpl,
    });

    await expect(
      createLocalStagingHttpServer({ runtime, host: '0.0.0.0', port: 0 }),
    ).rejects.toThrow(LocalStagingConfigurationError);

    for (const address of [
      '127.0.0.1',
      '127.0.1.1',
      '::1',
      '::ffff:127.0.0.1',
    ]) {
      expect(isLoopbackAddress(address)).toBe(true);
    }
    for (const address of [
      undefined,
      '',
      '10.0.0.1',
      '192.168.1.10',
      '0.0.0.0',
      '::',
    ]) {
      expect(isLoopbackAddress(address)).toBe(false);
    }
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('dusty')).toBe(false);
  });

  it('returns validation errors for malformed JSON and unknown routes', async () => {
    const targetFixture = fixture();
    const fake = createFakeGoogle();
    const started = await server(targetFixture, fake);

    const malformed = await fetch(`${started.url}/api/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-json',
    });
    expect(malformed.status).toBe(400);
    expect(await decodeJson(malformed)).toMatchObject({
      error: { code: 'validation-error' },
    });

    const unknownRoute = await fetch(`${started.url}/not-api`);
    expect(unknownRoute.status).toBe(404);
    expect(await decodeJson(unknownRoute)).toMatchObject({
      error: { code: 'not-found' },
    });

    const emptyPost = await fetch(`${started.url}/api/invitations`, {
      method: 'POST',
    });
    expect(emptyPost.status).toBe(400);
    expect(await decodeJson(emptyPost)).toMatchObject({
      error: { code: 'validation-error' },
    });

    const unknownMethod = await fetch(`${started.url}/api/quests`, {
      method: 'DELETE',
    });
    expect(unknownMethod.status).toBe(404);
    expect(await decodeJson(unknownMethod)).toMatchObject({
      error: { code: 'not-found' },
    });
  });

  it('reports port conflicts and formats startup failures safely', async () => {
    const targetFixture = fixture();
    const fake = createFakeGoogle();
    const started = await server(targetFixture, fake);

    await expect(
      startLocalStagingServer({
        workspaceRoot: targetFixture.workspaceRoot,
        homeDirectory: targetFixture.homeDirectory,
        configPath: targetFixture.configPath,
        trustedPolicyPath: targetFixture.trustedPolicyPath,
        fetchImpl: fake.fetchImpl,
        host: '127.0.0.1',
        port: started.port,
      }),
    ).rejects.toThrow(/already in use/);

    expect(
      formatStartupFailure(
        new LocalStagingStartupError('Safe startup message.'),
      ),
    ).toBe('Safe startup message.');
    expect(formatStartupFailure(new Error('SECRET'))).toMatch(/startup failed/);
  });

  it('rejects non-staging loaded runtime configuration before creating adapters', () => {
    const targetFixture = fixture();
    const loadedConfig = loadLocalStagingConfiguration({
      workspaceRoot: targetFixture.workspaceRoot,
      homeDirectory: targetFixture.homeDirectory,
      configPath: targetFixture.configPath,
      trustedPolicyPath: targetFixture.trustedPolicyPath,
    });
    expect(() =>
      createLocalStagingRuntime({
        loadedConfig: {
          ...loadedConfig,
          config: {
            ...loadedConfig.config,
            environment: 'production' as 'staging',
          },
        },
        fetchImpl: createFakeGoogle().fetchImpl,
      }),
    ).toThrow(LocalStagingConfigurationError);
  });

  it('uses the default gitignored .env.local and external trusted policy locations', () => {
    const targetFixture = fixture();
    const policyDirectory = join(
      targetFixture.homeDirectory,
      '.config',
      'family-quest',
    );
    mkdirSync(policyDirectory, { recursive: true });
    copyFileSync(
      targetFixture.trustedPolicyPath,
      join(policyDirectory, 'staging-trust.json'),
    );
    const loaded = loadLocalStagingConfiguration({
      workspaceRoot: targetFixture.workspaceRoot,
      homeDirectory: targetFixture.homeDirectory,
    });
    expect(loaded.configPath).toBe(
      join(targetFixture.workspaceRoot, '.env.local'),
    );
    expect(loaded.trustedPolicyPath).toBe(
      join(policyDirectory, 'staging-trust.json'),
    );
    expect(loaded.config.spreadsheetId).toBe(DEFAULT_SPREADSHEET_ID);
  });
});
