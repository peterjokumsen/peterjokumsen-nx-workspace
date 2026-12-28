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
  MAX_SCHEMA_CACHE_TTL_MS,
  createFamilyQuestRuntimeVerifier,
  verifyFamilyQuestRuntime,
  type FamilyQuestRuntimeConfig,
} from './runtime-verification';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  FAMILY_QUEST_LAYOUT_NAME,
  FAMILY_QUEST_SCHEMA_VERSION,
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_SHEET_NAMES,
  loadCanonicalFamilyQuestSchemaContract,
  sha256Hex,
} from './schema';
import { FakeGoogleSheetsTransport, type SheetCellValue } from './transport';

const spreadsheetId = 'runtime-verification-sheet';
const schemaAssetFileId = 'synthetic-schema-file';
const schemaAssetFolderId = 'synthetic-schema-folder';
const assetsFolderId = 'synthetic-assets-folder';
const assetFileId = 'synthetic-asset-file';
const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const ASSET_BYTES = new TextEncoder().encode('synthetic image bytes');
const ASSET_SHA256 = sha256Hex(ASSET_BYTES);

function rowFor(
  sheet: string,
  values: Readonly<Record<string, SheetCellValue>>,
): SheetCellValue[] {
  return (FAMILY_QUEST_SHEET_HEADERS[sheet] as readonly string[]).map(
    (header) => values[header] ?? '',
  );
}

function tables(
  assetOverrides: Readonly<Record<string, SheetCellValue>> = {},
): Record<string, SheetCellValue[][]> {
  const result: Record<string, SheetCellValue[][]> = {};
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    result[name] = [[...FAMILY_QUEST_SHEET_HEADERS[name]]];
  }
  result['Meta']?.push(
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
  result['Assets']?.push(
    rowFor('Assets', {
      id: 'asset-runtime-cover',
      entityType: 'quest',
      entityId: 'quest-synthetic',
      purpose: 'cover',
      style: 'rpg',
      theme: 'any',
      driveFileId: assetFileId,
      version: 1,
      altText: 'Synthetic cover',
      sortOrder: 0,
      enabled: true,
      fileName: 'cover.png',
      folder: assetsFolderId,
      sha256: ASSET_SHA256,
      ...assetOverrides,
    }),
  );
  return result;
}

function createSheetsTransport(
  environment: FamilyQuestRuntimeEnvironment = 'staging',
  rows: Record<string, SheetCellValue[][]> = tables(),
): FakeGoogleSheetsTransport {
  const transport = new FakeGoogleSheetsTransport(
    spreadsheetId,
    'Synthetic Runtime Sheet',
    environment,
  );
  for (const [name, values] of Object.entries(rows)) {
    transport.setSheetValues(name, values);
  }
  return transport;
}

function createDriveTransport(
  environment: FamilyQuestRuntimeEnvironment = 'staging',
  rawSchema: string = loadCanonicalFamilyQuestSchemaContract().raw,
): FakeGoogleDriveTransport {
  const drive = new FakeGoogleDriveTransport(environment);
  drive.setFile(
    {
      id: schemaAssetFileId,
      name: 'schema.json',
      mimeType: 'application/json',
      parents: [schemaAssetFolderId],
    },
    rawSchema,
  );
  drive.setFile(
    {
      id: assetFileId,
      name: 'cover.png',
      mimeType: 'image/png',
      parents: [assetsFolderId],
    },
    ASSET_BYTES,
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
    assetsFolderId,
    ...overrides,
  };
}

async function expectRejection(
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
  expect(toApiError(error).message).toBe(error.message);
  if (stage !== undefined) {
    expect(error.stage).toBe(stage);
  }
}

describe('Family Quest runtime schema and digest verification', () => {
  it('verifies a valid canonical schema, mirror and private enabled assets', async () => {
    await expect(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(),
        driveTransport: createDriveTransport(),
        clock: { now: () => T0 },
      }),
    ).resolves.toEqual({
      environment: 'staging',
      spreadsheetId,
      schemaVersion: 3,
      layoutName: 'family-quest',
      schemaDigest: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
      verifiedAt: T0,
    });
  });

  it('fails closed with safe stages for configuration, mirror, metadata, schema, asset and provider errors', async () => {
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config({ spreadsheetId: '' }),
        sheetsTransport: createSheetsTransport(),
        driveTransport: createDriveTransport(),
      }),
      'configuration',
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config({ schemaCacheTtlMs: MAX_SCHEMA_CACHE_TTL_MS + 1 }),
        sheetsTransport: createSheetsTransport(),
        driveTransport: createDriveTransport(),
      }),
      'configuration',
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config({ expectedSchemaDigest: '0'.repeat(64) }),
        sheetsTransport: createSheetsTransport(),
        driveTransport: createDriveTransport(),
      }),
      'configuration',
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport('production'),
        driveTransport: createDriveTransport(),
      }),
      'configuration',
    );

    const wrongMirrorName = createDriveTransport();
    wrongMirrorName.setFile(
      {
        id: schemaAssetFileId,
        name: 'other.json',
        mimeType: 'application/json',
        parents: [schemaAssetFolderId],
      },
      loadCanonicalFamilyQuestSchemaContract().raw,
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(),
        driveTransport: wrongMirrorName,
      }),
      'schema-mirror',
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(),
        driveTransport: createDriveTransport('staging', '{}'),
      }),
      'schema-mirror',
    );

    const wrongSpreadsheet = createSheetsTransport();
    const wrongMetadata = {
      ...wrongSpreadsheet,
      getSpreadsheet: async () => ({
        spreadsheetId: 'other',
        title: 'Wrong',
        sheets: [],
      }),
    } as unknown as FakeGoogleSheetsTransport;
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: wrongMetadata,
        driveTransport: createDriveTransport(),
      }),
      'spreadsheet-metadata',
    );

    const missingMeta = createSheetsTransport();
    missingMeta.deleteSheet('Meta');
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: missingMeta,
        driveTransport: createDriveTransport(),
      }),
      'spreadsheet-schema',
    );

    const badSheet = createSheetsTransport('staging', {
      ...tables(),
      Meta: [['key', 'value']],
    });
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: badSheet,
        driveTransport: createDriveTransport(),
      }),
      'spreadsheet-schema',
    );

    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config({ assetsFolderId: undefined }),
        sheetsTransport: createSheetsTransport(),
        driveTransport: createDriveTransport(),
      }),
      'enabled-assets',
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(
          'staging',
          tables({ altText: '' }),
        ),
        driveTransport: createDriveTransport(),
      }),
      'enabled-assets',
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(
          'staging',
          tables({ fileName: 'cover.txt' }),
        ),
        driveTransport: createDriveTransport(),
      }),
      'enabled-assets',
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(
          'staging',
          tables({ sha256: '0'.repeat(64) }),
        ),
        driveTransport: createDriveTransport(),
      }),
      'enabled-assets',
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(
          'staging',
          tables({ driveFileId: schemaAssetFileId }),
        ),
        driveTransport: createDriveTransport(),
      }),
      'enabled-assets',
    );
    const failingSheets = createSheetsTransport();
    failingSheets.batchGetValues = async () => {
      throw new Error('provider detail');
    };
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: failingSheets,
        driveTransport: createDriveTransport(),
      }),
      'provider',
    );
  });

  it('caches verification with bounded TTL, coalesces concurrent checks and invalidates safely', async () => {
    let now = '2026-01-10T00:00:00.000Z';
    let calls = 0;
    const sheets = createSheetsTransport();
    const originalGetSpreadsheet = sheets.getSpreadsheet.bind(sheets);
    sheets.getSpreadsheet = async (id) => {
      calls += 1;
      return originalGetSpreadsheet(id);
    };
    const verifier = createFamilyQuestRuntimeVerifier({
      config: config({ schemaCacheTtlMs: 60_000 }),
      sheetsTransport: sheets,
      driveTransport: createDriveTransport(),
      clock: { now: () => parseIsoDateTime(now) as IsoDateTime },
    });
    const first = await Promise.all([verifier.verify(), verifier.verify()]);
    expect(first[0]).toEqual(first[1]);
    expect(calls).toBe(1);
    await verifier.verify();
    expect(calls).toBe(1);

    now = '2026-01-10T00:02:00.000Z';
    await verifier.verify();
    expect(calls).toBe(2);
    verifier.invalidate();
    await verifier.verify();
    expect(calls).toBe(3);
    await verifier.verifyAfterWrite();
    expect(calls).toBe(4);

    const failing = createFamilyQuestRuntimeVerifier({
      config: config(),
      sheetsTransport: {
        ...createSheetsTransport(),
        getSpreadsheet: async () => {
          throw new Error('down');
        },
      } as unknown as FakeGoogleSheetsTransport,
      driveTransport: createDriveTransport(),
    });
    await expectRejection(failing.verify(), 'provider');
    await expectRejection(failing.verify(), 'provider');
  });

  it('verifies enabled private assets with production purpose and style vocabulary', async () => {
    for (const overrides of [
      { purpose: 'map', style: 'pixel-art' },
      { purpose: 'crest', style: 'any' },
      { purpose: 'card', style: 'pixel-art' },
    ] as const) {
      await expect(
        verifyFamilyQuestRuntime({
          config: config(),
          sheetsTransport: createSheetsTransport('staging', tables(overrides)),
          driveTransport: createDriveTransport(),
          clock: { now: () => T0 },
        }),
      ).resolves.toMatchObject({
        schemaVersion: 3,
        layoutName: 'family-quest',
        schemaDigest: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
      });
    }
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(
          'staging',
          tables({
            purpose: 'map',
            style: 'pixel-art',
            driveFileId: schemaAssetFileId,
          }),
        ),
        driveTransport: createDriveTransport(),
      }),
      'enabled-assets',
    );
  });

  it('accepts enabled private assets in nested subfolders of the assets folder', async () => {
    const imagesFolderId = 'synthetic-images-folder';
    const charactersFolderId = 'synthetic-characters-folder';
    const drive = createDriveTransport();
    drive.setFile(
      {
        id: imagesFolderId,
        name: 'images',
        mimeType: 'application/vnd.google-apps.folder',
        parents: [assetsFolderId],
      },
      '',
    );
    drive.setFile(
      {
        id: charactersFolderId,
        name: 'characters',
        mimeType: 'application/vnd.google-apps.folder',
        parents: [imagesFolderId],
      },
      '',
    );
    drive.setFile(
      {
        id: assetFileId,
        name: 'cover.png',
        mimeType: 'image/png',
        parents: [charactersFolderId],
      },
      ASSET_BYTES,
    );
    await expect(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(),
        driveTransport: drive,
        clock: { now: () => T0 },
      }),
    ).resolves.toMatchObject({
      environment: 'staging',
      schemaVersion: 3,
      layoutName: 'family-quest',
      schemaDigest: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
    });
  });

  it('rejects enabled assets outside the configured assets folder or with invalid ancestry', async () => {
    const outsideFolderId = 'synthetic-outside-folder';
    const outsideDrive = createDriveTransport();
    outsideDrive.setFile(
      {
        id: outsideFolderId,
        name: 'outside',
        mimeType: 'application/vnd.google-apps.folder',
        parents: [],
      },
      '',
    );
    outsideDrive.setFile(
      {
        id: assetFileId,
        name: 'cover.png',
        mimeType: 'image/png',
        parents: [outsideFolderId],
      },
      ASSET_BYTES,
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(),
        driveTransport: outsideDrive,
      }),
      'enabled-assets',
    );

    const trashedFolderId = 'synthetic-trashed-folder';
    const trashedDrive = createDriveTransport();
    trashedDrive.setFile(
      {
        id: trashedFolderId,
        name: 'trashed',
        mimeType: 'application/vnd.google-apps.folder',
        parents: [assetsFolderId],
        trashed: true,
      },
      '',
    );
    trashedDrive.setFile(
      {
        id: assetFileId,
        name: 'cover.png',
        mimeType: 'image/png',
        parents: [trashedFolderId],
      },
      ASSET_BYTES,
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(),
        driveTransport: trashedDrive,
      }),
      'enabled-assets',
    );

    const cycleA = 'synthetic-cycle-a';
    const cycleB = 'synthetic-cycle-b';
    const cyclicDrive = createDriveTransport();
    cyclicDrive.setFile(
      {
        id: cycleA,
        name: 'a',
        mimeType: 'application/vnd.google-apps.folder',
        parents: [cycleB],
      },
      '',
    );
    cyclicDrive.setFile(
      {
        id: cycleB,
        name: 'b',
        mimeType: 'application/vnd.google-apps.folder',
        parents: [cycleA],
      },
      '',
    );
    cyclicDrive.setFile(
      {
        id: assetFileId,
        name: 'cover.png',
        mimeType: 'image/png',
        parents: [cycleA],
      },
      ASSET_BYTES,
    );
    await expectRejection(
      verifyFamilyQuestRuntime({
        config: config(),
        sheetsTransport: createSheetsTransport(),
        driveTransport: cyclicDrive,
      }),
      'enabled-assets',
    );
  });
});
