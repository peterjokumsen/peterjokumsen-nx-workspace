import { encodeSwaClientPrincipal } from '@peterjokumsen/family-quest/api';
import {
  parseIsoDateTime,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_MEMBERS,
} from '@peterjokumsen/family-quest/domain';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  FAMILY_QUEST_LAYOUT_NAME,
  FAMILY_QUEST_SCHEMA_VERSION,
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_SHEET_NAMES,
  FamilyQuestRuntimeConfigurationError,
  GoogleDriveHttpTransport,
  GoogleSheetsHttpTransport,
  loadCanonicalFamilyQuestSchemaContract,
  type FamilyQuestSchemaDetectionReport,
} from '@peterjokumsen/family-quest/sheets';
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
  DEFAULT_LOCAL_API_HOST,
  DEFAULT_LOCAL_API_PORT,
  formatStartupFailure,
  formatVerificationStartupFailure,
  GOOGLE_DRIVE_READONLY_SCOPE,
  GOOGLE_SHEETS_READONLY_SCOPE,
  isLoopbackAddress,
  isLoopbackHost,
  LocalStagingStartupError,
  startLocalStagingServer,
} from './local-staging-server';

const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const SHEETS_HOST = 'sheets.googleapis.com';
const DRIVE_HOST = 'www.googleapis.com';
const TOKEN_HOST = 'oauth2.googleapis.com';

function rowFor(
  sheet: string,
  values: Readonly<Record<string, string | number | boolean | undefined>>,
): (string | number | boolean)[] {
  return (FAMILY_QUEST_SHEET_HEADERS[sheet] as readonly string[]).map(
    (header) => values[header] ?? '',
  );
}

function createTables(): Record<string, (string | number | boolean)[][]> {
  const tables: Record<string, (string | number | boolean)[][]> = {};
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    tables[name] = [[...FAMILY_QUEST_SHEET_HEADERS[name]]];
  }
  tables['Meta']?.push(
    rowFor('Meta', {
      key: 'schemaVersion',
      value: String(FAMILY_QUEST_SCHEMA_VERSION),
    }),
    rowFor('Meta', { key: 'layoutName', value: FAMILY_QUEST_LAYOUT_NAME }),
    rowFor('Meta', {
      key: 'schemaDigest',
      value: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
    }),
    rowFor('Meta', { key: 'initializedAt', value: T0 }),
  );
  for (const member of SYNTHETIC_MEMBERS) {
    tables['Members']?.push(
      rowFor('Members', {
        id: member.id,
        displayName: member.displayName,
        role: member.role,
        status: member.status,
        createdAt: member.createdAt,
        identityProvider: member.identityProvider,
        identitySubject: member.identitySubject,
      }),
    );
  }
  for (const quest of SYNTHETIC_FAMILY_QUESTS) {
    tables['Quests']?.push(
      rowFor('Quests', {
        id: quest.id,
        title: quest.title,
        description: quest.description,
        status: quest.status,
        revision: quest.revision,
        updatedAt: quest.updatedAt,
        completedDate: quest.completedDate ?? '',
        completedByMemberId: quest.completedByMemberId ?? '',
      }),
    );
  }
  return tables;
}

interface FakeGoogleState {
  tables: Record<string, (string | number | boolean)[][]>;
  readonly calls: { url: string; method: string; hostname: string }[];
  readonly tokenScopes: string[];
  failSheetsRead: boolean;
  failToken: boolean;
  schemaRaw: string;
}

function createFakeGoogle(
  options: {
    readonly tables?: Record<string, (string | number | boolean)[][]>;
    readonly schemaRaw?: string;
  } = {},
): { state: FakeGoogleState; fetchImpl: typeof fetch } {
  const state: FakeGoogleState = {
    tables: options.tables ?? createTables(),
    calls: [],
    tokenScopes: [],
    failSheetsRead: false,
    failToken: false,
    schemaRaw:
      options.schemaRaw ?? loadCanonicalFamilyQuestSchemaContract().raw,
  };
  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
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
        return new Response('token unavailable', { status: 503 });
      }
      const body = String(init?.body ?? '');
      const assertion = new URLSearchParams(body).get('assertion');
      if (assertion === null) {
        return new Response('missing assertion', { status: 400 });
      }
      const claims = JSON.parse(
        Buffer.from(assertion.split('.')[1] as string, 'base64url').toString(
          'utf8',
        ),
      ) as { scope?: string };
      if (typeof claims.scope !== 'string') {
        return new Response('missing scope', { status: 400 });
      }
      state.tokenScopes.push(claims.scope);
      return new Response(
        JSON.stringify({ access_token: `token-${state.tokenScopes.length}` }),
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
        return new Response('unexpected write', { status: 500 });
      }
      if (state.failSheetsRead) {
        return new Response('upstream unavailable', { status: 503 });
      }
      if (url.pathname.endsWith('/values:batchGet')) {
        const ranges = url.searchParams.getAll('ranges');
        return new Response(
          JSON.stringify({
            valueRanges: ranges.map((range) => {
              const name = range.split('!')[0] as string;
              const values = range.endsWith('!1:1')
                ? [state.tables[name]?.[0] ?? []]
                : (state.tables[name] ?? []);
              return { range, values };
            }),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          spreadsheetId: DEFAULT_SPREADSHEET_ID,
          properties: { title: 'Synthetic Staging Family Quest' },
          sheets: Object.keys(state.tables).map((title, index) => ({
            properties: {
              sheetId: index,
              title,
              gridProperties: { rowCount: 100, columnCount: 20 },
            },
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected fake request: ${method} ${rawUrl}`);
  }) as typeof fetch;
  return { state, fetchImpl };
}

function fixture(): TestStagingFixture {
  return createStagingFixture();
}

function loadConfig(target: TestStagingFixture) {
  return loadLocalStagingConfiguration({
    workspaceRoot: target.workspaceRoot,
    homeDirectory: target.homeDirectory,
    configPath: target.configPath,
    trustedPolicyPath: target.trustedPolicyPath,
  });
}

function runtime(
  target: TestStagingFixture = fixture(),
  fake = createFakeGoogle(),
) {
  return {
    target,
    fake,
    runtime: createLocalStagingRuntime({
      loadedConfig: loadConfig(target),
      fetchImpl: fake.fetchImpl,
      clock: { now: () => T0 },
    }),
  };
}

async function startServer(
  target: TestStagingFixture,
  fake = createFakeGoogle(),
) {
  return startLocalStagingServer({
    workspaceRoot: target.workspaceRoot,
    homeDirectory: target.homeDirectory,
    configPath: target.configPath,
    trustedPolicyPath: target.trustedPolicyPath,
    fetchImpl: fake.fetchImpl,
    port: 0,
    host: DEFAULT_LOCAL_API_HOST,
    clock: { now: () => T0 },
  });
}

function errorBody(response: Response): Promise<unknown> {
  return response.json();
}

describe('local staging backend runtime', () => {
  it('selects read-only Google adapters, serves authenticated data and denies writes', async () => {
    const created = runtime();
    expect(created.runtime.repository).toBeDefined();
    expect(created.runtime.sheetsTransport).toBeInstanceOf(
      GoogleSheetsHttpTransport,
    );
    expect(created.runtime.driveTransport).toBeInstanceOf(
      GoogleDriveHttpTransport,
    );
    const started = await startServer(created.target, created.fake);
    try {
      const health = await fetch(`${started.url}/healthz`);
      expect(await health.json()).toEqual({
        status: 'ok',
        mode: 'staging',
        repository: 'google-staging',
        writeMode: 'read-only',
      });
      const quests = await fetch(`${started.url}/api/quests`);
      expect(quests.status).toBe(200);
      expect((await quests.json()) as { quests: readonly unknown[] }).toEqual(
        expect.objectContaining({
          quests: expect.arrayContaining([
            expect.objectContaining({
              id: 'quest-lantern-hollow',
              title: 'The Lantern of Ember Hollow',
            }),
          ]),
        }),
      );
      const guild = await fetch(`${started.url}/api/guild`);
      expect(guild.status).toBe(200);
      const guildBody = (await guild.json()) as {
        members: readonly unknown[];
        characters: readonly unknown[];
      };
      expect(guildBody.members).toHaveLength(SYNTHETIC_MEMBERS.length);
      expect(guildBody.characters).toHaveLength(0);
      const me = await fetch(`${started.url}/api/me`);
      expect(await me.json()).toMatchObject({
        member: { id: 'member-robin' },
      });

      const write = await fetch(`${started.url}/api/invitations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'local-write-1',
          recipientLabel: 'Blocked',
          recipientIdentityProvider: 'github',
          recipientIdentitySubject: 'synthetic-blocked',
          expiresAt: '2030-01-01T00:00:00.000Z',
        }),
      });
      expect(write.status).toBe(403);
      expect(await errorBody(write)).toMatchObject({
        error: { code: 'forbidden' },
      });
      expect(
        created.fake.state.calls.some((call) => call.method !== 'GET'),
      ).toBe(true); // token POST is allowed; no Sheets write occurred.
      expect(
        created.fake.state.calls.some(
          (call) => call.hostname === SHEETS_HOST && call.method !== 'GET',
        ),
      ).toBe(false);
      expect(created.fake.state.tokenScopes).toContain(
        GOOGLE_SHEETS_READONLY_SCOPE,
      );
      expect(created.fake.state.tokenScopes).toContain(
        GOOGLE_DRIVE_READONLY_SCOPE,
      );

      const missingRoute = await fetch(`${started.url}/api/unknown`);
      expect(missingRoute.status).toBe(404);
      const notApi = await fetch(`${started.url}/other`);
      expect(notApi.status).toBe(404);
      const badJson = await fetch(`${started.url}/api/auth/logout`, {
        method: 'POST',
        body: '{not json',
        headers: { 'Content-Type': 'application/json' },
      });
      expect(badJson.status).toBe(400);
      const logout = await fetch(`${started.url}/api/auth/logout`, {
        method: 'POST',
      });
      expect(await logout.json()).toEqual({ logoutUrl: '/.auth/logout' });
      await expect(
        fetch(`${started.url}/api/auth/logout`, {
          method: 'POST',
          body: 'x'.repeat(1024 * 1024 + 1),
        }),
      ).rejects.toThrow();
    } finally {
      await started.close();
    }
  });

  it('injects the configured local identity server-side and rejects missing or revoked members', async () => {
    const unknown = fixture();
    unknown.writeConfig({
      FAMILY_QUEST_LOCAL_IDENTITY_SUBJECT: 'synthetic-absent',
    });
    const unknownStarted = await startServer(unknown);
    try {
      const response = await fetch(`${unknownStarted.url}/api/quests`);
      expect(response.status).toBe(401);
    } finally {
      await unknownStarted.close();
    }

    const revoked = fixture();
    revoked.writeConfig({
      FAMILY_QUEST_LOCAL_IDENTITY_SUBJECT: 'synthetic-casey',
      FAMILY_QUEST_LOCAL_IDENTITY_PROVIDER: 'github',
    });
    const revokedStarted = await startServer(revoked);
    try {
      const response = await fetch(`${revokedStarted.url}/api/quests`);
      expect(response.status).toBe(403);
    } finally {
      await revokedStarted.close();
    }

    const header = encodeSwaClientPrincipal({
      identityProvider: 'github',
      userId: 'synthetic-unknown',
      userDetails: 'Unknown',
    });
    const forged = fixture();
    const forgedRuntime = runtime(forged);
    const request = await forgedRuntime.runtime.api.handle({
      method: 'GET',
      path: '/api/me',
      headers: { 'x-ms-client-principal': header },
    });
    expect(request.status).toBe(401);
  });

  it('returns a generic HTTP 500 for provider failures without leaking private details', async () => {
    const created = runtime();
    const started = await startServer(created.target, created.fake);
    try {
      created.fake.state.failSheetsRead = true;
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
        DEFAULT_ASSETS_FOLDER_ID,
        'upstream unavailable',
        'synthetic-robin',
      ]) {
        expect(text).not.toContain(sensitive);
      }
      expect(text).not.toContain('Lantern of Ember Hollow');
    } finally {
      await started.close();
    }
  });

  it('fails closed at startup for incompatible schema and token failures without leaking secrets', async () => {
    const target = fixture();
    const tables = createTables();
    delete tables['Meta'];
    const fake = createFakeGoogle({ tables });
    let caught: unknown;
    try {
      await startServer(target, fake);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LocalStagingStartupError);
    const message = (caught as Error).message;
    expect(message).toMatch(/failed startup verification/);
    expect(message).toMatch(/incompatible with the canonical schema version 3/);
    expect(message).toMatch(/Detected spreadsheet layout: incompatible/);
    expect(message).toMatch(/Missing canonical tabs: Meta/);
    for (const sensitive of [
      TEST_SERVICE_ACCOUNT_EMAIL,
      TEST_PROJECT_ID,
      DEFAULT_SPREADSHEET_ID,
      DEFAULT_SCHEMA_FILE_ID,
      DEFAULT_ASSETS_FOLDER_ID,
      target.privateKey,
    ]) {
      expect(message).not.toContain(sensitive);
    }

    const badMirror = createFakeGoogle({ schemaRaw: '{}' });
    await expect(startServer(fixture(), badMirror)).rejects.toThrow(
      /Drive schema\.json mirror/,
    );

    const failedToken = createFakeGoogle();
    failedToken.state.failToken = true;
    await expect(startServer(fixture(), failedToken)).rejects.toThrow(
      /credential validity\/revocation/,
    );
  });

  it('adds safe layout details only for spreadsheet-schema failures', async () => {
    const incompatibleReport: FamilyQuestSchemaDetectionReport = {
      layout: 'incompatible',
      schemaVersion: null,
      layoutName: null,
      tabs: {
        observed: ['Members'],
        missing: ['Meta'],
        unexpected: ['LegacyOnly'],
      },
      headerIssues: [
        {
          sheet: 'Members',
          kind: 'missing-column',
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
    const message = await buildVerificationStartupFailure(
      new FamilyQuestRuntimeConfigurationError('spreadsheet-schema'),
      { detectLayout: async () => incompatibleReport },
    );
    expect(message).toContain('Detected spreadsheet layout: incompatible.');
    expect(message).toContain('Missing canonical tabs: Meta.');
    expect(message).toContain('Unexpected tabs: LegacyOnly.');
    expect(message).toContain('Meta issues: missing.');
    expect(message).toContain('Header issues on: Members.');

    const canonicalReport: FamilyQuestSchemaDetectionReport = {
      layout: 'canonical-v3',
      schemaVersion: 3,
      layoutName: 'family-quest',
      tabs: { observed: [], missing: [], unexpected: [] },
      headerIssues: [],
      meta: {
        schemaVersion: 3,
        layoutName: 'family-quest',
        schemaDigest: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
        initializedAt: T0,
        issues: [],
      },
    };
    const canonicalMessage = await buildVerificationStartupFailure(
      new FamilyQuestRuntimeConfigurationError('spreadsheet-schema'),
      { detectLayout: async () => canonicalReport },
    );
    expect(canonicalMessage).toContain('Canonical v3 tabs and headers matched');
    const fallback = await buildVerificationStartupFailure(
      new FamilyQuestRuntimeConfigurationError('spreadsheet-schema'),
      {
        detectLayout: async () => {
          throw new Error('detect failed');
        },
      },
    );
    expect(fallback).toContain('canonical schema version 3');
    expect(
      await buildVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('configuration'),
        { detectLayout: async () => incompatibleReport },
      ),
    ).toContain('runtime configuration is invalid');
  });

  it('maps each runtime failure stage to safe actionable startup guidance', () => {
    expect(
      formatVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('schema-mirror'),
      ),
    ).toMatch(/Drive schema\.json mirror/);
    expect(
      formatVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('spreadsheet-metadata'),
      ),
    ).toMatch(/spreadsheet metadata/);
    expect(
      formatVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('spreadsheet-schema'),
      ),
    ).toMatch(/canonical schema version 3/);
    expect(
      formatVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('enabled-assets'),
      ),
    ).toMatch(/enabled Drive assets/);
    expect(
      formatVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('provider'),
      ),
    ).toMatch(/credential validity\/revocation/);
    expect(
      formatVerificationStartupFailure(
        new FamilyQuestRuntimeConfigurationError('configuration'),
      ),
    ).toMatch(/runtime configuration is invalid/);
    expect(formatVerificationStartupFailure(new Error('other'))).toMatch(
      /failed startup verification/,
    );
    expect(
      formatStartupFailure(new LocalStagingConfigurationError('bad config')),
    ).toBe('bad config');
    expect(
      formatStartupFailure(
        new FamilyQuestRuntimeConfigurationError('spreadsheet-metadata'),
      ),
    ).toMatch(/spreadsheet metadata/);
    expect(formatStartupFailure(new Error('raw'))).toMatch(
      /staging startup failed/,
    );
  });

  it('validates loopback binding and reports port conflicts and malformed URLs safely', async () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('10.0.0.1')).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('127.0.0.2')).toBe(true);
    expect(isLoopbackHost('192.168.1.2')).toBe(false);

    const created = runtime();
    await expect(
      createLocalStagingHttpServer({
        runtime: created.runtime,
        host: '0.0.0.0',
        port: 0,
      }),
    ).rejects.toThrow(LocalStagingConfigurationError);
    const first = await createLocalStagingHttpServer({
      runtime: created.runtime,
      host: DEFAULT_LOCAL_API_HOST,
      port: 0,
    });
    try {
      await expect(
        createLocalStagingHttpServer({
          runtime: created.runtime,
          host: DEFAULT_LOCAL_API_HOST,
          port: first.port,
        }),
      ).rejects.toThrow(/port is already in use/);
    } finally {
      await first.close();
    }
    expect(DEFAULT_LOCAL_API_PORT).toBe(3333);
  });

  it('rejects production or wrong-environment loaded runtime configuration before adapters', () => {
    const target = fixture();
    const loaded = loadConfig(target);
    expect(() =>
      createLocalStagingRuntime({
        loadedConfig: {
          ...loaded,
          config: { ...loaded.config, environment: 'production' as never },
        },
      }),
    ).toThrow(LocalStagingConfigurationError);
    expect(() =>
      createLocalStagingRuntime({
        loadedConfig: {
          ...loaded,
          config: { ...loaded.config, repository: 'mock' as never },
        },
      }),
    ).toThrow(LocalStagingConfigurationError);
  });

  it('exposes read-only adapter constructors', () => {
    expect(GoogleSheetsHttpTransport).toBeDefined();
    expect(GoogleDriveHttpTransport).toBeDefined();
  });
});
