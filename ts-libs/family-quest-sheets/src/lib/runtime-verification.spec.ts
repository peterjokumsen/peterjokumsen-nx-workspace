import {
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_MEMBERS,
  parseIsoDateTime,
  toApiError,
  type IsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import {
  FakeGoogleDriveTransport,
  type FamilyQuestRuntimeEnvironment,
} from './google-drive-transport';
import { encodeAssetRowV2 } from './rows';
import {
  FamilyQuestRuntimeConfigurationError,
  MAX_SCHEMA_CACHE_TTL_MS,
  createFamilyQuestRuntimeVerifier,
  verifyFamilyQuestRuntime,
  type FamilyQuestRuntimeConfig,
} from './runtime-verification';
import {
  FAMILY_QUEST_V2_SHEET_HEADERS,
  type FamilyQuestV2SheetName,
} from './schema';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  loadCanonicalFamilyQuestSchemaContract,
  sha256Hex,
} from './schema-contract';
import { FakeGoogleSheetsTransport } from './transport';

const spreadsheetId = 'runtime-verification-sheet';
const schemaAssetFileId = 'synthetic-schema-file';
const schemaAssetFolderId = 'synthetic-schema-folder';
const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');

function targetTables(): Record<FamilyQuestV2SheetName, string[][]> {
  const tables = {} as Record<FamilyQuestV2SheetName, string[][]>;
  for (const name of Object.keys(
    FAMILY_QUEST_V2_SHEET_HEADERS,
  ) as FamilyQuestV2SheetName[]) {
    tables[name] = [[...FAMILY_QUEST_V2_SHEET_HEADERS[name]]];
  }
  tables.Meta = [
    ['key', 'value'],
    ['schemaVersion', '2'],
    ['layoutName', 'family-quest'],
    ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
    ['initializedAt', T0],
  ];
  return tables;
}

function createSheetsTransport(
  environment: FamilyQuestRuntimeEnvironment,
): FakeGoogleSheetsTransport {
  const transport = new FakeGoogleSheetsTransport(
    spreadsheetId,
    'Synthetic Runtime Sheet',
    environment,
  );
  for (const [name, rows] of Object.entries(targetTables())) {
    transport.setSheetValues(name, rows);
  }
  return transport;
}

function createDriveTransport(
  environment: FamilyQuestRuntimeEnvironment,
): FakeGoogleDriveTransport {
  const drive = new FakeGoogleDriveTransport(environment);
  drive.setFile(
    {
      id: schemaAssetFileId,
      name: 'schema.json',
      mimeType: 'application/json',
      parents: [schemaAssetFolderId],
    },
    loadCanonicalFamilyQuestSchemaContract().raw,
  );
  return drive;
}

function config(
  overrides: Partial<FamilyQuestRuntimeConfig> = {},
): FamilyQuestRuntimeConfig {
  return {
    environment: 'staging',
    spreadsheetId,
    schemaAssetFileId,
    schemaAssetFolderId,
    ...overrides,
  };
}

async function expectGenericRejection(
  promise: Promise<unknown>,
  stage?: string,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(FamilyQuestRuntimeConfigurationError);
  const error = caught as FamilyQuestRuntimeConfigurationError;
  expect(error.code).toBe('internal-error');
  expect(error.status).toBe(500);
  expect(error.message).toBe(
    'Family Quest runtime configuration is unavailable.',
  );
  expect(error.details).toBeUndefined();
  expect(toApiError(error).message).toBe(
    'Family Quest runtime configuration is unavailable.',
  );
  if (stage !== undefined) {
    expect(error.stage).toBe(stage);
  }
}

describe('Family Quest runtime schema and digest verification', () => {
  it('records a safe failure stage while keeping the generic API error contract', async () => {
    await expectGenericRejection(
      verifyFamilyQuestRuntime({
        config: config({ spreadsheetId: '' }),
        sheetsTransport: createSheetsTransport('staging'),
        driveTransport: createDriveTransport('staging'),
      }),
      'configuration',
    );

    const badMirror = createDriveTransport('staging');
    badMirror.setFile(
      {
        id: schemaAssetFileId,
        name: 'other.json',
        mimeType: 'application/json',
        parents: [schemaAssetFolderId],
      },
      loadCanonicalFamilyQuestSchemaContract().raw,
    );
    await expectGenericRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport('staging'),
        driveTransport: badMirror,
      }),
      'schema-mirror',
    );

    const incompatibleSheets = createSheetsTransport('staging');
    incompatibleSheets.deleteSheet('Meta');
    await expectGenericRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: incompatibleSheets,
        driveTransport: createDriveTransport('staging'),
      }),
      'spreadsheet-schema',
    );

    const unavailableSheets = createSheetsTransport('staging');
    jest
      .spyOn(unavailableSheets, 'getSpreadsheet')
      .mockRejectedValueOnce(new Error('provider body secret'));
    await expectGenericRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: unavailableSheets,
        driveTransport: createDriveTransport('staging'),
      }),
      'provider',
    );
  });

  it('verifies matching staging/production environments and rejects configuration problems generically', async () => {
    const clock = { now: () => T0 };
    const staging = await verifyFamilyQuestRuntime({
      config: config(),
      sheetsTransport: createSheetsTransport('staging'),
      driveTransport: createDriveTransport('staging'),
      clock,
    });
    expect(staging).toEqual({
      environment: 'staging',
      spreadsheetId,
      schemaVersion: 2,
      layoutName: 'family-quest',
      schemaDigest: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
      verifiedAt: T0,
    });

    const production = await verifyFamilyQuestRuntime({
      config: config({
        environment: 'production',
        spreadsheetId: 'production-sheet',
      }),
      sheetsTransport: (() => {
        const transport = new FakeGoogleSheetsTransport(
          'production-sheet',
          'Production Sheet',
          'production',
        );
        for (const [name, rows] of Object.entries(targetTables())) {
          transport.setSheetValues(name, rows);
        }
        return transport;
      })(),
      driveTransport: createDriveTransport('production'),
      clock,
    });
    expect(production.environment).toBe('production');

    await expectGenericRejection(
      verifyFamilyQuestRuntime({
        config: config({ environment: 'production' }),
        sheetsTransport: createSheetsTransport('staging'),
        driveTransport: createDriveTransport('staging'),
      }),
    );
    await expectGenericRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: new FakeGoogleSheetsTransport(
          spreadsheetId,
          'No environment',
        ),
        driveTransport: createDriveTransport('staging'),
      }),
    );
    await expectGenericRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport('staging'),
        driveTransport: createDriveTransport('production'),
      }),
    );
    for (const badConfig of [
      config({ spreadsheetId: '' }),
      config({ schemaAssetFileId: 'contains space' }),
      config({ expectedSchemaDigest: '0'.repeat(64) }),
      config({ schemaCacheTtlMs: 0 }),
    ]) {
      await expectGenericRejection(
        verifyFamilyQuestRuntime({
          config: badConfig,
          sheetsTransport: createSheetsTransport('staging'),
          driveTransport: createDriveTransport('staging'),
        }),
      );
    }
  });

  it('fails closed on Drive mirror or spreadsheet schema incompatibility without leaking details', async () => {
    const canonical = loadCanonicalFamilyQuestSchemaContract().raw;
    const driveFailures: readonly ((
      drive: FakeGoogleDriveTransport,
    ) => void)[] = [
      (drive) => {
        drive.setFile(
          {
            id: schemaAssetFileId,
            name: 'other.json',
            mimeType: 'application/json',
            parents: [schemaAssetFolderId],
          },
          canonical,
        );
      },
      (drive) => {
        drive.setFile(
          {
            id: schemaAssetFileId,
            name: 'schema.json',
            mimeType: 'application/json',
            parents: ['other-environment-folder'],
          },
          canonical,
        );
      },
      (drive) => {
        drive.setFile(
          {
            id: schemaAssetFileId,
            name: 'schema.json',
            mimeType: 'application/json',
            parents: [schemaAssetFolderId],
          },
          `${canonical} `,
        );
      },
      (drive) => drive.deleteFile(schemaAssetFileId),
    ];
    for (const mutateDrive of driveFailures) {
      const drive = createDriveTransport('staging');
      mutateDrive(drive);
      const result = verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport('staging'),
        driveTransport: drive,
      });
      await expectGenericRejection(result);
      await result.catch((error: unknown) => {
        expect(String(error)).not.toContain(schemaAssetFileId);
        expect(String(error)).not.toContain(schemaAssetFolderId);
        expect(String(error)).not.toContain(canonical.slice(0, 40));
      });
    }

    const sheetFailures: readonly ((
      sheets: FakeGoogleSheetsTransport,
    ) => void)[] = [
      (sheets) => sheets.deleteSheet('Meta'),
      (sheets) => {
        const abilities = [...FAMILY_QUEST_V2_SHEET_HEADERS.Abilities];
        abilities[0] = 'wrong';
        sheets.setSheetValues('Abilities', [abilities]);
      },
      (sheets) => {
        sheets.setSheetValues('Meta', [
          ['key', 'value'],
          ['schemaVersion', '1'],
          ['layoutName', 'family-quest'],
          ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
          ['initializedAt', T0],
        ]);
      },
      (sheets) => {
        sheets.setSheetValues('Characters', [
          [...FAMILY_QUEST_V2_SHEET_HEADERS.Characters],
          [
            'bad-id',
            'Name',
            'Title',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '1',
            '',
            '',
            '',
          ],
        ]);
      },
    ];
    for (const mutateSheets of sheetFailures) {
      const sheets = createSheetsTransport('staging');
      mutateSheets(sheets);
      await expectGenericRejection(
        verifyFamilyQuestRuntime({
          config: config(),
          sheetsTransport: sheets,
          driveTransport: createDriveTransport('staging'),
        }),
      );
    }
  });

  it('caches bounded verification, invalidates, revalidates after writes and retries after failure', async () => {
    let nowMs = Date.parse(T0);
    const clock = {
      now(): IsoDateTime {
        return new Date(nowMs).toISOString() as IsoDateTime;
      },
    };
    const sheets = createSheetsTransport('staging');
    const drive = createDriveTransport('staging');
    const sheetsGetSpy = jest.spyOn(sheets, 'getSpreadsheet');
    const sheetsBatchSpy = jest.spyOn(sheets, 'batchGetValues');
    const driveMetaSpy = jest.spyOn(drive, 'getFileMetadata');
    const driveContentSpy = jest.spyOn(drive, 'getFileContent');
    const verifier = createFamilyQuestRuntimeVerifier({
      config: config({ schemaCacheTtlMs: 60_000 }),
      sheetsTransport: sheets,
      driveTransport: drive,
      clock,
    });

    await verifier.verify();
    expect(sheetsGetSpy).toHaveBeenCalledTimes(2);
    expect(sheetsBatchSpy).toHaveBeenCalledTimes(1);
    expect(driveMetaSpy).toHaveBeenCalledTimes(1);
    expect(driveContentSpy).toHaveBeenCalledTimes(1);

    await verifier.verify();
    expect(sheetsGetSpy).toHaveBeenCalledTimes(2);
    expect(sheetsBatchSpy).toHaveBeenCalledTimes(1);

    nowMs += 59_999;
    await verifier.verify();
    expect(sheetsBatchSpy).toHaveBeenCalledTimes(1);

    nowMs += 1;
    await verifier.verify();
    expect(sheetsBatchSpy).toHaveBeenCalledTimes(2);

    verifier.invalidate();
    await verifier.verify();
    expect(sheetsBatchSpy).toHaveBeenCalledTimes(3);

    await verifier.verifyAfterWrite();
    expect(sheetsBatchSpy).toHaveBeenCalledTimes(4);

    drive.setFile(
      {
        id: schemaAssetFileId,
        name: 'schema.json',
        mimeType: 'application/json',
        parents: [schemaAssetFolderId],
      },
      '{"tampered":true}',
    );
    nowMs += 60_000;
    await expectGenericRejection(verifier.verify());
    await expectGenericRejection(verifier.verify());
  });

  it('bounds cache TTL configuration and rejects excessive TTL values generically', async () => {
    for (const schemaCacheTtlMs of [
      MAX_SCHEMA_CACHE_TTL_MS + 1,
      86_400_000,
      Number.POSITIVE_INFINITY,
    ]) {
      await expectGenericRejection(
        verifyFamilyQuestRuntime({
          config: config({ schemaCacheTtlMs }),
          sheetsTransport: createSheetsTransport('staging'),
          driveTransport: createDriveTransport('staging'),
        }),
      );
      const verifier = createFamilyQuestRuntimeVerifier({
        config: config({ schemaCacheTtlMs }),
        sheetsTransport: createSheetsTransport('staging'),
        driveTransport: createDriveTransport('staging'),
      });
      await expectGenericRejection(verifier.verify());
    }
    await expect(
      verifyFamilyQuestRuntime({
        config: config({ schemaCacheTtlMs: MAX_SCHEMA_CACHE_TTL_MS }),
        sheetsTransport: createSheetsTransport('staging'),
        driveTransport: createDriveTransport('staging'),
      }),
    ).resolves.toMatchObject({ environment: 'staging' });
  });

  it('does not let conditional in-flight verification repopulate stale cache after invalidation', async () => {
    const sheets = createSheetsTransport('staging');
    const drive = createDriveTransport('staging');
    const originalContent = drive.getFileContent.bind(drive);
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const contentSpy = jest
      .spyOn(drive, 'getFileContent')
      .mockImplementationOnce(async (fileId) => {
        const content = await originalContent(fileId);
        startedResolve();
        await gate;
        return content;
      });
    const verifier = createFamilyQuestRuntimeVerifier({
      config: config({ schemaCacheTtlMs: 60_000 }),
      sheetsTransport: sheets,
      driveTransport: drive,
      clock: { now: () => T0 },
    });

    const first = verifier.verify();
    const concurrent = verifier.verify();
    await started;
    expect(contentSpy).toHaveBeenCalledTimes(1);

    drive.setFile(
      {
        id: schemaAssetFileId,
        name: 'schema.json',
        mimeType: 'application/json',
        parents: [schemaAssetFolderId],
      },
      '{"tampered":true}',
    );
    verifier.invalidate();
    await expectGenericRejection(verifier.verify());
    release();
    await expectGenericRejection(first);
    await expectGenericRejection(concurrent);
    await expectGenericRejection(verifier.verify());
    expect(contentSpy).toHaveBeenCalledTimes(3);
  });

  it('starts a fresh request for post-write verification during an in-flight pre-write request', async () => {
    const sheets = createSheetsTransport('staging');
    const drive = createDriveTransport('staging');
    const originalBatchGet = sheets.batchGetValues.bind(sheets);
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const batchSpy = jest
      .spyOn(sheets, 'batchGetValues')
      .mockImplementationOnce(async (...args) => {
        const result = await originalBatchGet(...args);
        startedResolve();
        await gate;
        return result;
      });
    const verifier = createFamilyQuestRuntimeVerifier({
      config: config({ schemaCacheTtlMs: 60_000 }),
      sheetsTransport: sheets,
      driveTransport: drive,
      clock: { now: () => T0 },
    });
    const preWrite = verifier.verify();
    await started;
    const postWrite = verifier.verifyAfterWrite();
    await expect(postWrite).resolves.toMatchObject({ environment: 'staging' });
    expect(batchSpy).toHaveBeenCalledTimes(2);
    release();
    await expectGenericRejection(preWrite);
    const callsAfterPostWrite = batchSpy.mock.calls.length;
    await expect(verifier.verify()).resolves.toMatchObject({
      environment: 'staging',
    });
    expect(batchSpy).toHaveBeenCalledTimes(callsAfterPostWrite);
  });

  it('fails closed on provider failures without caching and retries with a new request', async () => {
    const sheets = createSheetsTransport('staging');
    const drive = createDriveTransport('staging');
    const contentSpy = jest
      .spyOn(drive, 'getFileContent')
      .mockRejectedValueOnce(new Error('provider unavailable'));
    const verifier = createFamilyQuestRuntimeVerifier({
      config: config({ schemaCacheTtlMs: 60_000 }),
      sheetsTransport: sheets,
      driveTransport: drive,
      clock: { now: () => T0 },
    });
    const first = verifier.verify();
    const shared = verifier.verify();
    await expectGenericRejection(first);
    await expectGenericRejection(shared);
    expect(contentSpy).toHaveBeenCalledTimes(1);
    await expect(verifier.verify()).resolves.toMatchObject({
      environment: 'staging',
    });
    expect(contentSpy).toHaveBeenCalledTimes(2);
    await expect(verifier.verify()).resolves.toMatchObject({
      environment: 'staging',
    });
    expect(contentSpy).toHaveBeenCalledTimes(2);

    contentSpy.mockRejectedValueOnce(new Error('write-time provider failure'));
    await expectGenericRejection(verifier.verifyAfterWrite());
    await expect(verifier.verify()).resolves.toMatchObject({
      environment: 'staging',
    });
    expect(contentSpy).toHaveBeenCalledTimes(4);
  });

  it('verifies enabled assets against environment-local Drive metadata and bytes', async () => {
    const assetFileId = 'synthetic-asset-file';
    const assetsFolderId = 'synthetic-assets-folder';
    const bytes = new TextEncoder().encode('synthetic-image-content');
    const checksum = sha256Hex(bytes);
    const member = SYNTHETIC_MEMBERS[2];
    const assetsTables = targetTables();
    assetsTables.Members.push([
      member.id,
      '',
      member.displayName,
      member.role,
      member.status,
      member.createdAt,
      '',
      SYNTHETIC_IDENTITIES_BY_MEMBER[member.id].provider,
      SYNTHETIC_IDENTITIES_BY_MEMBER[member.id].subject,
    ]);
    assetsTables.Assets.push(
      encodeAssetRowV2({
        id: 'asset-disabled-placeholder',
        purpose: 'avatar',
        style: 'pixel',
        theme: 'any',
        version: 1,
        sortOrder: 0,
        enabled: false,
      }),
    );
    assetsTables.Assets.push(
      encodeAssetRowV2({
        id: 'asset-runtime-portrait',
        screen: 'home',
        purpose: 'background',
        style: 'pixel',
        theme: 'dark',
        driveFileId: assetFileId,
        version: 1,
        altText: 'Synthetic background',
        sortOrder: 0,
        enabled: true,
        fileName: 'background.png',
        folder: 'assets',
        sha256: checksum,
        ownerMemberId: member.id,
        kind: 'image',
        mediaType: 'image/png',
        byteSize: bytes.byteLength,
        storageProvider: 'google-drive',
        visibility: 'private',
        createdAt: T0,
      }),
    );
    const setup = () => {
      const sheets = new FakeGoogleSheetsTransport(
        spreadsheetId,
        'Synthetic Runtime Sheet',
        'staging',
      );
      for (const [name, rows] of Object.entries(assetsTables)) {
        sheets.setSheetValues(name, rows);
      }
      const drive = createDriveTransport('staging');
      drive.setFile(
        {
          id: assetFileId,
          name: 'background.png',
          mimeType: 'image/png',
          parents: [assetsFolderId],
        },
        bytes,
      );
      return {
        sheets,
        drive,
        config: config({ assetsFolderId }),
      };
    };
    const valid = setup();
    await expect(
      verifyFamilyQuestRuntime({
        config: valid.config,
        sheetsTransport: valid.sheets,
        driveTransport: valid.drive,
        clock: { now: () => T0 },
      }),
    ).resolves.toMatchObject({
      environment: 'staging',
      spreadsheetId,
    });

    const invalidMutations: readonly ((
      ctx: ReturnType<typeof setup>,
    ) => void)[] = [
      (ctx) => {
        ctx.drive.setFile(
          {
            id: assetFileId,
            name: 'background.png',
            mimeType: 'image/png',
            parents: [assetsFolderId],
          },
          new TextEncoder().encode('tampered-image-content'),
        );
      },
      (ctx) => {
        ctx.drive.setFile(
          {
            id: assetFileId,
            name: 'background.png',
            mimeType: 'image/png',
            parents: ['other-environment-folder'],
          },
          bytes,
        );
      },
      (ctx) => {
        ctx.drive.setFile(
          {
            id: assetFileId,
            name: 'other.png',
            mimeType: 'image/png',
            parents: [assetsFolderId],
          },
          bytes,
        );
      },
      (ctx) => {
        ctx.drive.setFile(
          {
            id: assetFileId,
            name: 'background.png',
            mimeType: 'image/jpeg',
            parents: [assetsFolderId],
          },
          bytes,
        );
      },
      (ctx) => {
        ctx.drive.setFile(
          {
            id: assetFileId,
            name: 'background.png',
            mimeType: 'image/png',
            parents: [assetsFolderId],
            trashed: true,
          },
          bytes,
        );
      },
      (ctx) => {
        const rows = ctx.sheets.readSheet('Assets');
        const row = [...(rows[2] as unknown[])];
        row[7] = schemaAssetFileId;
        ctx.sheets.setSheetValues('Assets', [
          rows[0] as string[],
          rows[1] as string[],
          row as string[],
        ]);
      },
      (ctx) => {
        const rows = ctx.sheets.readSheet('Assets');
        const row = [...(rows[2] as unknown[])];
        row[20] = 99;
        ctx.sheets.setSheetValues('Assets', [
          rows[0] as string[],
          rows[1] as string[],
          row as string[],
        ]);
      },
      (ctx) => {
        const rows = ctx.sheets.readSheet('Assets');
        const row = [...(rows[2] as unknown[])];
        row[21] = 'synthetic';
        ctx.sheets.setSheetValues('Assets', [
          rows[0] as string[],
          rows[1] as string[],
          row as string[],
        ]);
      },
      (ctx) => {
        const rows = ctx.sheets.readSheet('Assets');
        const row = [...(rows[2] as unknown[])];
        row[11] = 'false';
        ctx.sheets.setSheetValues('Assets', [
          rows[0] as string[],
          rows[1] as string[],
          row as string[],
        ]);
        ctx.drive.setFile(
          {
            id: assetFileId,
            name: 'background.png',
            mimeType: 'image/png',
            parents: [assetsFolderId],
          },
          new TextEncoder().encode('tampered-disabled-asset-content'),
        );
      },
      (ctx) => {
        const rows = ctx.sheets.readSheet('Assets');
        const row = [...(rows[2] as unknown[])];
        row[11] = 'false';
        row[17] = '';
        ctx.sheets.setSheetValues('Assets', [
          rows[0] as string[],
          rows[1] as string[],
          row as string[],
        ]);
      },
      (ctx) => ctx.drive.deleteFile(assetFileId),
    ];
    for (const mutate of invalidMutations) {
      const ctx = setup();
      mutate(ctx);
      const result = verifyFamilyQuestRuntime({
        config: ctx.config,
        sheetsTransport: ctx.sheets,
        driveTransport: ctx.drive,
      });
      await expectGenericRejection(result);
      await result.catch((error: unknown) => {
        expect(String(error)).not.toContain(assetFileId);
        expect(String(error)).not.toContain(assetsFolderId);
      });
    }
    const missingFolderConfig = setup();
    const result = verifyFamilyQuestRuntime({
      config: {
        environment: 'staging',
        spreadsheetId,
        schemaAssetFileId,
        schemaAssetFolderId,
      },
      sheetsTransport: missingFolderConfig.sheets,
      driveTransport: missingFolderConfig.drive,
    });
    await expectGenericRejection(result);
  });

  it('rejects transporters bound to a different spreadsheet identity', async () => {
    const foreignTransport = new FakeGoogleSheetsTransport(
      'other-spreadsheet',
      'Other Sheet',
      'staging',
    );
    await expectGenericRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: foreignTransport,
        driveTransport: createDriveTransport('staging'),
      }),
    );
    const verifier = createFamilyQuestRuntimeVerifier({
      config: config(),
      sheetsTransport: foreignTransport,
      driveTransport: createDriveTransport('staging'),
    });
    await expectGenericRejection(verifier.verify());
  });
});
