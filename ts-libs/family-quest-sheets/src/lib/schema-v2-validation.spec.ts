import {
  DomainValidationError,
  parseIsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import { decodeAbilityRowV2, decodeAssetRowV2 } from './rows';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_SHEET_NAMES,
  FAMILY_QUEST_V2_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_NAMES,
  type FamilyQuestV2SheetName,
} from './schema';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  loadCanonicalFamilyQuestSchemaContract,
} from './schema-contract';
import {
  assertFamilyQuestV2SheetHeader,
  detectFamilyQuestSchemaLayout,
  inspectFamilyQuestHeader,
  validateFamilyQuestV2Schema,
  validateFamilyQuestV2Table,
  validateFamilyQuestV2Tables,
} from './schema-v2-validation';
import { FakeGoogleSheetsTransport, type SheetCellValue } from './transport';

const spreadsheetId = 'v2-validation-test-sheet';
const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');

function targetTables(): Record<FamilyQuestV2SheetName, string[][]> {
  const tables = {} as Record<FamilyQuestV2SheetName, string[][]>;
  for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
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

function seedTables(
  transport: FakeGoogleSheetsTransport,
  tables: Record<string, string[][]>,
): void {
  for (const [name, rows] of Object.entries(tables)) {
    transport.setSheetValues(name, rows);
  }
}

function seedTargetTransport(): FakeGoogleSheetsTransport {
  const transport = new FakeGoogleSheetsTransport(spreadsheetId);
  seedTables(transport, targetTables());
  return transport;
}

function seedV1Transport(): FakeGoogleSheetsTransport {
  const transport = new FakeGoogleSheetsTransport(spreadsheetId);
  const tables: Record<string, string[][]> = {
    Meta: [
      ['key', 'value'],
      ['schemaVersion', '1'],
      ['initializedAt', T0],
    ],
  };
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    if (name !== 'Meta') {
      tables[name] = [[...FAMILY_QUEST_SHEET_HEADERS[name]]];
    }
  }
  seedTables(transport, tables);
  return transport;
}

function seedLegacyTransport(): FakeGoogleSheetsTransport {
  const transport = new FakeGoogleSheetsTransport(spreadsheetId);
  const contract = loadCanonicalFamilyQuestSchemaContract().contract;
  const tables: Record<string, string[][]> = {};
  for (const [name, headers] of Object.entries(contract.baseline.sheets)) {
    tables[name] = [[...headers]];
  }
  seedTables(transport, tables);
  return transport;
}

describe('Family Quest canonical schema contract loader', () => {
  it('verifies the bundled schema digest and exposes target metadata', () => {
    const loaded = loadCanonicalFamilyQuestSchemaContract();
    expect(loaded.digest).toBe(FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST);
    expect(loaded.contract.target.schemaVersion).toBe(2);
    expect(Object.keys(loaded.contract.target.sheets)).toEqual([
      ...FAMILY_QUEST_V2_SHEET_NAMES,
    ]);
    expect(loadCanonicalFamilyQuestSchemaContract()).toBe(loaded);
  });
});

describe('Family Quest v2 schema validation', () => {
  it('validates a complete target-v2 schema and returns decoded tables', async () => {
    const transport = seedTargetTransport();
    const validated = await validateFamilyQuestV2Schema(
      transport,
      spreadsheetId,
    );
    expect(validated.schemaVersion).toBe(2);
    expect(validated.schemaDigest).toBe(FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST);
    expect(validated.layoutName).toBe('family-quest');
    expect(Object.keys(validated.tables)).toEqual([
      ...FAMILY_QUEST_V2_SHEET_NAMES,
    ]);
    expect(validated.tables.Meta).toEqual([
      { key: 'schemaVersion', value: '2' },
      { key: 'layoutName', value: 'family-quest' },
      { key: 'schemaDigest', value: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST },
      { key: 'initializedAt', value: T0 },
    ]);
  });

  it('rejects missing, unexpected, duplicate, reordered and extra columns or tabs', async () => {
    const transport = seedTargetTransport();
    transport.deleteSheet('Meta');
    await expect(
      validateFamilyQuestV2Schema(transport, spreadsheetId),
    ).rejects.toThrow(/missing sheet Meta/);

    const extraTab = seedTargetTransport();
    extraTab.setSheetValues('Unexpected', [['key']]);
    await expect(
      validateFamilyQuestV2Schema(extraTab, spreadsheetId),
    ).rejects.toThrow(/unexpected sheet Unexpected/);

    const cases: readonly (readonly [string, string, RegExp])[] = [
      ['Abilities', 'duplicate', /duplicate column/],
      ['Abilities', 'missing', /missing column/],
      ['Abilities', 'unexpected', /unexpected column/],
      ['Abilities', 'reordered', /reordered columns/],
    ];
    for (const [sheet, mode, expected] of cases) {
      const drifted = seedTargetTransport();
      const header = [...FAMILY_QUEST_V2_SHEET_HEADERS.Abilities];
      if (mode === 'duplicate') {
        header[1] = header[0] as string;
      } else if (mode === 'missing') {
        header.pop();
      } else if (mode === 'unexpected') {
        header.push('extra');
      } else {
        [header[0], header[1]] = [header[1] as string, header[0] as string];
      }
      drifted.setSheetValues(sheet, [header]);
      await expect(
        validateFamilyQuestV2Schema(drifted, spreadsheetId),
      ).rejects.toThrow(expected);
    }

    const extraCell = targetTables();
    extraCell.Abilities.push([
      'ability-beacon',
      'character-luna',
      'Beacon',
      'Lights the way',
      'true',
      'false',
      '0',
      '1',
      'unexpected-extra',
    ]);
    expect(() => validateFamilyQuestV2Tables(extraCell)).toThrow(
      /extra populated columns/,
    );

    const paddedExtraBlank = targetTables();
    paddedExtraBlank.Abilities.push([
      'ability-beacon',
      'character-luna',
      'Beacon',
      'Lights the way',
      'true',
      'false',
      '0',
      '1',
      '',
    ]);
    expect(
      validateFamilyQuestV2Tables(paddedExtraBlank).Abilities,
    ).toHaveLength(1);
  });

  it('detects populated columns beyond column Z across the full used range', async () => {
    const extraRowTransport = seedTargetTransport();
    const extraRow = new Array<string>(27).fill('');
    extraRow.splice(
      0,
      8,
      'ability-beacon',
      'character-luna',
      'Beacon',
      'Lights the way',
      'true',
      'false',
      '0',
      '1',
    );
    extraRow[26] = 'beyond-z';
    extraRowTransport.setSheetValues('Abilities', [
      [...FAMILY_QUEST_V2_SHEET_HEADERS.Abilities],
      extraRow,
    ]);
    await expect(
      validateFamilyQuestV2Schema(extraRowTransport, spreadsheetId),
    ).rejects.toThrow(/extra populated columns/);

    const extraHeaderTransport = seedTargetTransport();
    const extraHeader = new Array<string>(27).fill('');
    extraHeader.splice(0, 8, ...FAMILY_QUEST_V2_SHEET_HEADERS.Abilities);
    extraHeader[26] = 'beyond-z-header';
    extraHeaderTransport.setSheetValues('Abilities', [extraHeader]);
    await expect(
      validateFamilyQuestV2Schema(extraHeaderTransport, spreadsheetId),
    ).rejects.toThrow(/unexpected column/);
    const report = await detectFamilyQuestSchemaLayout(
      extraHeaderTransport,
      spreadsheetId,
    );
    expect(report.headerIssues).toContainEqual({
      sheet: 'Abilities',
      kind: 'unexpected-column',
      unexpectedColumns: ['beyond-z-header'],
    });
  });

  it('accepts native provider booleans and integers without unsafe coercion', () => {
    const tables = targetTables() as unknown as Record<
      FamilyQuestV2SheetName,
      SheetCellValue[][]
    >;
    tables.Abilities.push([
      'ability-beacon',
      'character-luna',
      'Beacon',
      'Lights the way',
      true,
      false,
      0,
      1,
    ]);
    const decoded = validateFamilyQuestV2Tables(tables);
    expect(decoded.Abilities).toEqual([
      {
        id: 'ability-beacon',
        characterId: 'character-luna',
        name: 'Beacon',
        description: 'Lights the way',
        isUltimate: true,
        isSignature: false,
        sortOrder: 0,
        revision: 1,
      },
    ]);
    const asset = decodeAssetRowV2([
      'asset-native',
      'quest',
      'quest-library-map',
      '',
      'cover',
      'pixel',
      'dark',
      'drive-file-1',
      2,
      'Synthetic alt',
      0,
      true,
      'cover.png',
      'assets',
      '',
      '',
      'b'.repeat(64),
      'member-rowan',
      'image',
      'image/png',
      1024,
      'google-drive',
      'private',
      T0,
    ]);
    expect(asset).toMatchObject({
      id: 'asset-native',
      version: 2,
      sortOrder: 0,
      enabled: true,
      byteSize: 1024,
    });
    const invalidBooleanRows: readonly unknown[][] = [
      [1],
      ['TRUE'],
      ['1'],
      [null],
    ];
    for (const [invalid] of invalidBooleanRows) {
      expect(() =>
        decodeAbilityRowV2([
          'ability-beacon',
          'character-luna',
          'Beacon',
          'Lights the way',
          invalid as SheetCellValue,
          false,
          0,
          1,
        ]),
      ).toThrow(DomainValidationError);
    }
    const invalidIntegerRows: readonly unknown[][] = [
      [true],
      [1.5],
      [-1],
      ['01'],
      [' 1'],
      ['1.0'],
      [Number.MAX_SAFE_INTEGER + 1],
      [Number.NaN],
    ];
    for (const [invalid] of invalidIntegerRows) {
      expect(() =>
        decodeAbilityRowV2([
          'ability-beacon',
          'character-luna',
          'Beacon',
          'Lights the way',
          true,
          false,
          invalid as SheetCellValue,
          1,
        ]),
      ).toThrow(DomainValidationError);
    }
  });

  it('rejects malformed v2 rows, duplicate primary keys and invalid Meta', () => {
    const malformed = targetTables();
    malformed.Characters.push([
      'character-luna',
      'Luna',
      'Keeper',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      'not-an-integer',
      '',
      '',
      '',
    ]);
    expect(() => validateFamilyQuestV2Tables(malformed)).toThrow(
      DomainValidationError,
    );

    const duplicate = targetTables();
    const characterRow = [
      'character-luna',
      'Luna',
      'Keeper',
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
    ];
    duplicate.Characters.push(characterRow, [...characterRow]);
    expect(() =>
      validateFamilyQuestV2Table('Characters', duplicate.Characters),
    ).toThrow(/duplicate primary key/);

    const missingMeta = targetTables();
    missingMeta.Meta = missingMeta.Meta.filter(
      (row) => row[0] !== 'schemaDigest',
    );
    expect(() => validateFamilyQuestV2Tables(missingMeta)).toThrow(
      /missing required key schemaDigest/,
    );

    const unexpectedMeta = targetTables();
    unexpectedMeta.Meta.push(['extraKey', 'value']);
    expect(() => validateFamilyQuestV2Tables(unexpectedMeta)).toThrow(
      /unexpected key extraKey/,
    );

    const wrongVersion = targetTables();
    wrongVersion.Meta = wrongVersion.Meta.map((row) =>
      row[0] === 'schemaVersion' ? ['schemaVersion', '1'] : row,
    );
    expect(() => validateFamilyQuestV2Tables(wrongVersion)).toThrow(
      /schemaVersion must be 2/,
    );

    const badDigest = targetTables();
    badDigest.Meta = badDigest.Meta.map((row) =>
      row[0] === 'schemaDigest' ? ['schemaDigest', '0'.repeat(64)] : row,
    );
    expect(() => validateFamilyQuestV2Tables(badDigest)).toThrow(
      /schemaDigest must match/,
    );

    const duplicateMeta = targetTables();
    duplicateMeta.Meta.push(['layoutName', 'family-quest']);
    expect(() => validateFamilyQuestV2Tables(duplicateMeta)).toThrow(
      /duplicate primary key/,
    );
  });

  it('reports header issue kinds directly', () => {
    const expected = FAMILY_QUEST_V2_SHEET_HEADERS.Abilities;
    expect(inspectFamilyQuestHeader('Abilities', expected, undefined)).toEqual({
      sheet: 'Abilities',
      kind: 'missing-header',
    });
    expect(
      inspectFamilyQuestHeader('Abilities', expected, [...expected, 'extra']),
    ).toEqual({
      sheet: 'Abilities',
      kind: 'unexpected-column',
      unexpectedColumns: ['extra'],
    });
    expect(() =>
      assertFamilyQuestV2SheetHeader('Abilities', ['wrong']),
    ).toThrow(/missing column/);
  });
});

describe('Family Quest version-aware schema detection', () => {
  it('detects empty, legacy-live, repository-v1 and target-v2 layouts deterministically', async () => {
    const empty = new FakeGoogleSheetsTransport(spreadsheetId);
    expect(
      await detectFamilyQuestSchemaLayout(empty, spreadsheetId),
    ).toMatchObject({
      layout: 'empty',
      schemaVersion: null,
      tabs: { observed: [], missing: [], unexpected: [] },
      headerIssues: [],
    });

    const legacy = seedLegacyTransport();
    const legacyReport = await detectFamilyQuestSchemaLayout(
      legacy,
      spreadsheetId,
    );
    expect(legacyReport.layout).toBe('legacy-live-17-tab');
    expect(legacyReport.schemaVersion).toBeNull();
    expect(legacyReport.tabs.observed).toHaveLength(17);
    expect(legacyReport.tabs.missing).toEqual([]);
    expect(legacyReport.tabs.unexpected).toEqual([]);
    expect(legacyReport.headerIssues).toEqual([]);
    expect(legacyReport.meta.issues).toEqual(['missing']);

    const v1 = seedV1Transport();
    const v1Report = await detectFamilyQuestSchemaLayout(v1, spreadsheetId);
    expect(v1Report).toMatchObject({
      layout: 'repository-v1',
      schemaVersion: 1,
      tabs: { missing: [], unexpected: [] },
      headerIssues: [],
    });
    expect(v1Report.meta.issues).toEqual([]);

    const target = seedTargetTransport();
    const targetReport = await detectFamilyQuestSchemaLayout(
      target,
      spreadsheetId,
    );
    expect(targetReport).toMatchObject({
      layout: 'target-v2',
      schemaVersion: 2,
      layoutName: 'family-quest',
      tabs: { missing: [], unexpected: [] },
      headerIssues: [],
    });
    expect(targetReport.meta.issues).toEqual([]);
    expect(targetReport.meta.schemaDigest).toBe(
      FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
    );
  });

  it('reports drift, duplicate headers and Meta digest mismatches without mutating data', async () => {
    const reordered = seedTargetTransport();
    const abilities = [...FAMILY_QUEST_V2_SHEET_HEADERS.Abilities];
    [abilities[0], abilities[1]] = [
      abilities[1] as string,
      abilities[0] as string,
    ];
    reordered.setSheetValues('Abilities', [abilities]);
    const reorderedReport = await detectFamilyQuestSchemaLayout(
      reordered,
      spreadsheetId,
    );
    expect(reorderedReport.layout).toBe('unknown');
    expect(reorderedReport.headerIssues).toContainEqual({
      sheet: 'Abilities',
      kind: 'reordered-columns',
    });

    const duplicate = seedTargetTransport();
    const duplicateHeader = [...FAMILY_QUEST_V2_SHEET_HEADERS.Abilities];
    duplicateHeader[1] = duplicateHeader[0] as string;
    duplicate.setSheetValues('Abilities', [duplicateHeader]);
    const duplicateReport = await detectFamilyQuestSchemaLayout(
      duplicate,
      spreadsheetId,
    );
    expect(duplicateReport.layout).toBe('unknown');
    expect(duplicateReport.headerIssues).toContainEqual({
      sheet: 'Abilities',
      kind: 'duplicate-column',
      duplicateColumns: ['id'],
    });

    const badDigest = seedTargetTransport();
    badDigest.setSheetValues(
      'Meta',
      targetTables().Meta.map((row) =>
        row[0] === 'schemaDigest' ? ['schemaDigest', '0'.repeat(64)] : row,
      ),
    );
    const digestReport = await detectFamilyQuestSchemaLayout(
      badDigest,
      spreadsheetId,
    );
    expect(digestReport.layout).toBe('target-v2');
    expect(digestReport.meta.issues).toContain('digest-mismatch');

    const missingMeta = seedTargetTransport();
    missingMeta.deleteSheet('Meta');
    const missingMetaReport = await detectFamilyQuestSchemaLayout(
      missingMeta,
      spreadsheetId,
    );
    expect(missingMetaReport.layout).toBe('unknown');
    expect(missingMetaReport.tabs.missing).toContain('Meta');
    expect(missingMetaReport.meta.issues).toContain('missing');
  });
});
