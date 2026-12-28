import {
  parseIsoDateTime,
  toApiError,
  type IsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import {
  FakeGoogleDriveTransport,
  type FamilyQuestRuntimeEnvironment,
} from './google-drive-transport';
import {
  FamilyQuestRuntimeConfigurationError,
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
}

describe('Family Quest runtime schema and digest verification', () => {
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

    nowMs += 2;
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
});
