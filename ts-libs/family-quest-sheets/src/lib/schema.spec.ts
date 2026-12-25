import { createDeterministicClock } from '@peterjokumsen/family-quest/domain';
import {
  assertFamilyQuestSheetHeader,
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_SHEET_NAMES,
  FAMILY_QUEST_SHEETS_SCHEMA_VERSION,
  initializeFamilyQuestSchema,
  inspectFamilyQuestSchema,
  migrateFamilyQuestSchema,
  readCurrentFamilyQuestSchema,
  readFamilyQuestSheetTables,
  sheetReadRange,
  sheetWriteRange,
  writeFamilyQuestSheetTables,
} from './schema';
import { createInMemoryWriteSerializer } from './serializer';
import { FakeGoogleSheetsTransport } from './transport';

const spreadsheetId = 'schema-test-sheet';
const sheetNames = [...FAMILY_QUEST_SHEET_NAMES];

function createOptions() {
  const transport = new FakeGoogleSheetsTransport(spreadsheetId);
  const serializer = createInMemoryWriteSerializer();
  return { transport, serializer, spreadsheetId };
}

describe('Family Quest Sheets schema lifecycle', () => {
  it('initializes a blank spreadsheet idempotently and validates current schema', async () => {
    const { transport, serializer, spreadsheetId } = createOptions();
    const options = { transport, spreadsheetId, serializer };

    const first = await initializeFamilyQuestSchema(options);
    expect(first).toEqual({
      schemaVersion: FAMILY_QUEST_SHEETS_SCHEMA_VERSION,
      fromVersion: null,
      initialized: true,
      migrated: false,
      createdSheets: sheetNames,
    });
    for (const name of FAMILY_QUEST_SHEET_NAMES) {
      expect(transport.readSheet(name)[0]).toEqual([
        ...FAMILY_QUEST_SHEET_HEADERS[name],
      ]);
    }
    expect(transport.readSheet('Meta')).toEqual([
      ['key', 'value'],
      ['schemaVersion', '1'],
      ['initializedAt', '2026-01-10T00:00:00.000Z'],
    ]);

    const second = await initializeFamilyQuestSchema({
      transport,
      spreadsheetId,
      serializer,
      clock: createDeterministicClock('2026-02-01T00:00:00.000Z'),
    });
    expect(second).toEqual({
      schemaVersion: 1,
      fromVersion: 1,
      initialized: false,
      migrated: false,
      createdSheets: [],
    });

    const migrated = await migrateFamilyQuestSchema(options);
    expect(migrated).toEqual(second);
  });

  it('preserves existing rows when initializing a partially provisioned spreadsheet', async () => {
    const { transport, serializer, spreadsheetId } = createOptions();
    transport.setSheetValues('Members', [
      [...FAMILY_QUEST_SHEET_HEADERS.Members],
      [
        'member-existing',
        'Existing',
        'member',
        'active',
        '2026-01-01T00:00:00.000Z',
        'github',
        'synthetic-existing',
      ],
    ]);
    transport.setSheetValues('Characters', []);
    const result = await initializeFamilyQuestSchema({
      transport,
      spreadsheetId,
      serializer,
    });
    expect(result.createdSheets).toEqual(
      sheetNames.filter((name) => name !== 'Members' && name !== 'Characters'),
    );
    expect(transport.readSheet('Members')).toHaveLength(2);
    expect(transport.readSheet('Characters')[0]).toEqual([
      ...FAMILY_QUEST_SHEET_HEADERS.Characters,
    ]);
  });

  it('requires explicit serialization and explicit migration for older schemas', async () => {
    const { transport, serializer, spreadsheetId } = createOptions();
    await expect(
      initializeFamilyQuestSchema({ transport, spreadsheetId }),
    ).rejects.toThrow(/single-writer serializer/);
    await expect(
      migrateFamilyQuestSchema({ transport, spreadsheetId }),
    ).rejects.toThrow(/single-writer serializer/);
    await expect(
      migrateFamilyQuestSchema({ transport, spreadsheetId, serializer }),
    ).rejects.toThrow(/not initialized/);

    await initializeFamilyQuestSchema({ transport, spreadsheetId, serializer });
    const meta = transport.readSheet('Meta');
    meta[1] = ['schemaVersion', '0'];
    transport.setSheetValues('Meta', meta);
    await expect(
      initializeFamilyQuestSchema({ transport, spreadsheetId, serializer }),
    ).rejects.toThrow(/requires explicit migration/);

    const migration = await migrateFamilyQuestSchema({
      transport,
      spreadsheetId,
      serializer,
    });
    expect(migration).toEqual({
      schemaVersion: 1,
      fromVersion: 0,
      initialized: false,
      migrated: true,
      createdSheets: [],
    });
    expect(transport.readSheet('Meta')[1]).toEqual(['schemaVersion', '1']);
    expect(transport.readSheet('Meta')[2]).toEqual([
      'initializedAt',
      '2026-01-10T00:00:00.000Z',
    ]);
  });

  it('migrates legacy version 0 sheets by adding missing sheets/headers and preserving data', async () => {
    const { transport, serializer, spreadsheetId } = createOptions();
    transport.setSheetValues('Meta', [
      ['key', 'value'],
      ['schemaVersion', '0'],
      ['initializedAt', '2025-12-01T00:00:00.000Z'],
    ]);
    transport.setSheetValues('Members', [
      [...FAMILY_QUEST_SHEET_HEADERS.Members],
      [
        'member-legacy',
        'Legacy',
        'member',
        'active',
        '2025-12-01T00:00:00.000Z',
        'github',
        'synthetic-legacy',
      ],
    ]);
    transport.setSheetValues('Quests', []);
    const result = await migrateFamilyQuestSchema({
      transport,
      spreadsheetId,
      serializer,
      clock: createDeterministicClock('2026-03-01T00:00:00.000Z'),
    });
    expect(result.initialized).toBe(false);
    expect(result.migrated).toBe(true);
    expect(result.fromVersion).toBe(0);
    expect(result.createdSheets).toEqual(
      sheetNames.filter(
        (name) => name !== 'Meta' && name !== 'Members' && name !== 'Quests',
      ),
    );
    expect(transport.readSheet('Members')).toHaveLength(2);
    expect(transport.readSheet('Quests')[0]).toEqual([
      ...FAMILY_QUEST_SHEET_HEADERS.Quests,
    ]);
    expect(transport.readSheet('Meta')).toEqual([
      ['key', 'value'],
      ['schemaVersion', '1'],
      ['initializedAt', '2025-12-01T00:00:00.000Z'],
    ]);
  });

  it('rejects missing, empty, malformed, newer or unexpected schema states and rows', async () => {
    const { transport, serializer, spreadsheetId } = createOptions();
    const options = { transport, spreadsheetId, serializer };

    transport.setSheetValues('Meta', [
      ['key', 'value'],
      ['schemaVersion', '2'],
    ]);
    await expect(initializeFamilyQuestSchema(options)).rejects.toThrow(
      /Unsupported Family Quest sheet schema version 2/,
    );
    transport.setSheetValues('Meta', [
      ['key', 'value'],
      ['other', 'value'],
    ]);
    await expect(initializeFamilyQuestSchema(options)).rejects.toThrow(
      /missing schemaVersion/,
    );
    transport.setSheetValues('Meta', [
      ['key', 'value'],
      ['schemaVersion', 'abc'],
    ]);
    await expect(initializeFamilyQuestSchema(options)).rejects.toThrow(
      /non-negative integer/,
    );
    transport.setSheetValues('Meta', []);

    await initializeFamilyQuestSchema(options);
    transport.deleteSheet('Requests');
    await expect(initializeFamilyQuestSchema(options)).rejects.toThrow(
      /Family Quest sheet Requests is missing/,
    );
    transport.setSheetValues('Requests', []);
    await expect(initializeFamilyQuestSchema(options)).rejects.toThrow(
      /missing headers/,
    );
    transport.setSheetValues('Requests', [
      [...FAMILY_QUEST_SHEET_HEADERS.Requests],
    ]);
    transport.setSheetValues('Members', [['wrong', 'headers']]);
    await expect(initializeFamilyQuestSchema(options)).rejects.toThrow(
      /unexpected headers/,
    );
    transport.setSheetValues('Members', [
      [...FAMILY_QUEST_SHEET_HEADERS.Members],
      new Array<string>(FAMILY_QUEST_SHEET_HEADERS.Members.length + 1).fill(
        'x',
      ),
    ]);
    await expect(initializeFamilyQuestSchema(options)).rejects.toThrow(
      /too many columns/,
    );
  });

  it('validates headers directly and inspects/reads/current tables', async () => {
    const { transport, serializer, spreadsheetId } = createOptions();
    const options = { transport, spreadsheetId, serializer };

    expect(() => assertFamilyQuestSheetHeader('Members', undefined)).toThrow(
      /unexpected headers/,
    );
    expect(() => assertFamilyQuestSheetHeader('Members', [])).toThrow(
      /unexpected headers/,
    );
    expect(() => assertFamilyQuestSheetHeader('Members', ['wrong'])).toThrow(
      /unexpected headers/,
    );
    expect(() =>
      assertFamilyQuestSheetHeader('Members', [
        ...FAMILY_QUEST_SHEET_HEADERS.Members,
      ]),
    ).not.toThrow();
    expect(sheetReadRange('Members')).toBe('Members!A1:Z');
    expect(sheetWriteRange('Members')).toBe('Members!A1');

    const before = await inspectFamilyQuestSchema(transport, spreadsheetId);
    expect(before.schemaVersion).toBeNull();
    expect(before.missingSheets).toEqual(sheetNames);
    await expect(
      readFamilyQuestSheetTables(transport, spreadsheetId, ['Members']),
    ).rejects.toThrow(/is missing/);

    await initializeFamilyQuestSchema(options);
    const after = await inspectFamilyQuestSchema(transport, spreadsheetId);
    expect(after.schemaVersion).toBe(1);
    expect(after.missingSheets).toEqual([]);
    const tables = await readCurrentFamilyQuestSchema(transport, spreadsheetId);
    expect(Object.keys(tables)).toEqual(sheetNames);

    const subset = { Members: tables.Members };
    await writeFamilyQuestSheetTables(options, subset);
    expect(transport.readSheet('Members')).toHaveLength(1);

    transport.setSheetValues('Meta', []);
    await expect(
      readFamilyQuestSheetTables(transport, spreadsheetId, ['Members']),
    ).rejects.toThrow(/missing schemaVersion/);
    transport.setSheetValues('Meta', [
      ['key', 'value'],
      ['schemaVersion', '0'],
    ]);
    await expect(
      readFamilyQuestSheetTables(transport, spreadsheetId, ['Members']),
    ).rejects.toThrow(/not current/);
    transport.setSheetValues('Meta', [
      ['key', 'value'],
      ['schemaVersion', '1'],
    ]);
    transport.setSheetValues('Members', []);
    await expect(
      readFamilyQuestSheetTables(transport, spreadsheetId, ['Members']),
    ).rejects.toThrow(/missing headers/);
    transport.deleteSheet('Members');
    await expect(
      readFamilyQuestSheetTables(transport, spreadsheetId, ['Members']),
    ).rejects.toThrow(/Family Quest sheet Members is missing/);
  });
});
