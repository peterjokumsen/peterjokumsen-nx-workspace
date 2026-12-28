import { createProductionShapedFamilyQuestTables } from './production-shaped-fixtures';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  FAMILY_QUEST_LAYOUT_NAME,
  FAMILY_QUEST_SCHEMA_VERSION,
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_SHEET_NAMES,
  assertFamilyQuestSheetHeader,
  detectFamilyQuestSchemaLayout,
  inspectFamilyQuestHeader,
  loadCanonicalFamilyQuestSchemaContract,
  normalizeFamilyQuestTableRows,
  sha256Hex,
  validateFamilyQuestSchema,
  validateFamilyQuestSchemaTables,
  validateFamilyQuestTable,
} from './schema';
import { FakeGoogleSheetsTransport, type SheetCellValue } from './transport';

const spreadsheetId = 'schema-test-sheet';
const T0 = '2026-01-10T00:00:00.000Z';

function rowFor(
  sheet: string,
  values: Readonly<Record<string, SheetCellValue>>,
): SheetCellValue[] {
  return (FAMILY_QUEST_SHEET_HEADERS[sheet] as readonly string[]).map(
    (header) => values[header] ?? '',
  );
}

function minimalTables(): Record<string, SheetCellValue[][]> {
  const tables: Record<string, SheetCellValue[][]> = {};
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    tables[name] = [[...FAMILY_QUEST_SHEET_HEADERS[name]]];
  }
  (tables['Meta'] as SheetCellValue[][]).push(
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
  return tables;
}

function transportWith(
  tables: Record<string, SheetCellValue[][]> = minimalTables(),
): FakeGoogleSheetsTransport {
  const transport = new FakeGoogleSheetsTransport(
    spreadsheetId,
    'Synthetic Schema Sheet',
    'staging',
  );
  for (const [name, rows] of Object.entries(tables)) {
    transport.setSheetValues(name, rows);
  }
  return transport;
}

describe('canonical schema contract', () => {
  it('loads the reviewed single schema contract with its digest', () => {
    const loaded = loadCanonicalFamilyQuestSchemaContract();
    expect(loaded.digest).toBe(FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST);
    expect(sha256Hex(loaded.raw)).toBe(FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST);
    expect(loaded.contract.schemaVersion).toBe(3);
    expect(loaded.contract.layoutName).toBe('family-quest');
    expect(loaded.contract.status).toBe('current');
    expect(loaded.contract.contractFormatVersion).toBe(1);
    expect(loaded.contract.contractName).toBe('family-quest');
    expect(FAMILY_QUEST_SHEET_NAMES).toHaveLength(18);
    expect(FAMILY_QUEST_SHEET_NAMES).not.toContain('MutationJournal');
    expect(FAMILY_QUEST_SHEET_NAMES).toContain('Meta');
    expect(loaded.contract.requestContract?.['supportedTypes']).toEqual([
      'quest.create',
      'content.edit',
      'content.revert',
      'quest.start',
      'quest.complete',
      'quest.dispute',
      'quest.resolve-dispute',
      'profile.edit',
    ]);
  });

  it('inspects and validates ordered headers strictly', () => {
    const expected = ['id', 'name'];
    expect(inspectFamilyQuestHeader('T', expected, undefined)).toEqual({
      sheet: 'T',
      kind: 'missing-header',
    });
    expect(inspectFamilyQuestHeader('T', expected, ['id', 2])).toEqual({
      sheet: 'T',
      kind: 'unexpected-column',
      unexpectedColumns: ['<non-string number>'],
    });
    expect(inspectFamilyQuestHeader('T', expected, ['id', 'id'])).toEqual({
      sheet: 'T',
      kind: 'duplicate-column',
      duplicateColumns: ['id'],
    });
    expect(inspectFamilyQuestHeader('T', expected, ['id'])).toEqual({
      sheet: 'T',
      kind: 'missing-column',
      missingColumns: ['name'],
    });
    expect(inspectFamilyQuestHeader('T', expected, ['id', 'x'])).toEqual({
      sheet: 'T',
      kind: 'missing-column',
      missingColumns: ['name'],
      unexpectedColumns: ['x'],
    });
    expect(inspectFamilyQuestHeader('T', expected, ['name', 'id'])).toEqual({
      sheet: 'T',
      kind: 'reordered-columns',
    });
    expect(inspectFamilyQuestHeader('T', expected, ['id', 'name'])).toBeNull();
    expect(assertFamilyQuestSheetHeader('Meta', ['key', 'value'])).toEqual([
      'key',
      'value',
    ]);
    expect(() => assertFamilyQuestSheetHeader('Unknown', ['id'])).toThrow(
      /Unknown Family Quest sheet/,
    );
    expect(() => assertFamilyQuestSheetHeader('Meta', ['key'])).toThrow(
      /missing column/,
    );
  });

  it('normalizes blank rows and pads trailing cells while rejecting extra populated cells', () => {
    expect(
      normalizeFamilyQuestTableRows('Meta', [
        ['key', 'value'],
        ['schemaVersion', '3'],
        ['', ''],
      ]),
    ).toEqual([['schemaVersion', '3']]);
    expect(
      normalizeFamilyQuestTableRows('Meta', [
        ['key', 'value'],
        ['schemaVersion'],
      ]),
    ).toEqual([['schemaVersion', '']]);
    expect(() =>
      normalizeFamilyQuestTableRows('Meta', [
        ['key', 'value'],
        ['schemaVersion', '3', 7],
      ]),
    ).toThrow(/extra populated columns/);
    expect(() => normalizeFamilyQuestTableRows('Meta', [])).toThrow(
      /missing headers/,
    );
  });

  it('validates every canonical table and Meta metadata', () => {
    const tables = minimalTables();
    const validated = validateFamilyQuestSchemaTables(tables);
    expect(validated.schemaVersion).toBe(3);
    expect(validated.layoutName).toBe('family-quest');
    expect(validated.schemaDigest).toBe(FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST);

    expect(() =>
      validateFamilyQuestSchemaTables({
        ...tables,
        Unexpected: [['id']],
      }),
    ).toThrow(/unexpected sheet/);
    expect(() =>
      validateFamilyQuestSchemaTables({
        ...tables,
        Characters: [['id']],
      }),
    ).toThrow(/missing column/);
    expect(() =>
      validateFamilyQuestSchemaTables({
        ...tables,
        Characters: [
          [...FAMILY_QUEST_SHEET_HEADERS['Characters'], 'unexpected'],
        ],
      }),
    ).toThrow(/unexpected column/);
    expect(() =>
      validateFamilyQuestSchemaTables({
        ...tables,
        Meta: [['key']],
      }),
    ).toThrow(/missing/);
    expect(() =>
      validateFamilyQuestSchemaTables({
        ...tables,
        Characters: [
          [...FAMILY_QUEST_SHEET_HEADERS['Characters']],
          rowFor('Characters', { id: 'character-luna', name: 'Luna' }),
          rowFor('Characters', { id: 'character-luna', name: 'Luna Two' }),
        ],
      }),
    ).toThrow(/duplicate primary key/);
    expect(() =>
      validateFamilyQuestSchemaTables({
        ...tables,
        Characters: [
          [...FAMILY_QUEST_SHEET_HEADERS['Characters']],
          rowFor('Characters', { name: 'Missing Id' }),
        ],
      }),
    ).toThrow(/missing primary key/);
  });

  it('rejects malformed cell values and historical rows with invalid present values', () => {
    const tables = minimalTables();
    const base = [...(tables['Quests'] as SheetCellValue[][])];
    const withQuest = [
      ...base,
      rowFor('Quests', {
        id: 'quest-one',
        title: 'Quest',
        description: 'Desc',
        status: 'open',
        revision: 1,
        updatedAt: T0,
      }),
    ];
    expect(validateFamilyQuestTable('Quests', withQuest)).toHaveLength(1);

    const invalidCases: readonly [string, string, SheetCellValue[]][] = [
      [
        'Quests',
        'status',
        ['quest-one', 'Title', '', 'Desc', '', 'Open', '', '', '', 1, T0],
      ],
      [
        'Quests',
        'revision',
        ['quest-one', 'Title', '', 'Desc', '', 'open', '', '', '', '1.5', T0],
      ],
      [
        'Quests',
        'updatedAt',
        ['quest-one', 'Title', '', 'Desc', '', 'open', '', '', '', 1, 'bad'],
      ],
      [
        'Quests',
        'dueDate',
        [
          'quest-one',
          'Title',
          '',
          'Desc',
          '2026-02-30',
          'open',
          '',
          '',
          '',
          1,
          T0,
        ],
      ],
      ['Meta', 'value', ['schemaVersion', '3', 'extra']],
      [
        'Requests',
        'payload',
        [
          'request-one',
          'quest.start',
          '[]',
          'member-robin',
          T0,
          '',
          '',
          'pending',
          '',
          '',
          '',
          '',
          '',
          '',
          T0,
          1,
          'key-1',
          '',
          '',
        ],
      ],
      [
        'Requests',
        'resultReferences',
        [
          'request-one',
          'quest.start',
          '{}',
          'member-robin',
          T0,
          '',
          '',
          'pending',
          '',
          '',
          '',
          '',
          '{}',
          '',
          T0,
          1,
          'key-1',
          '',
          '',
        ],
      ],
    ];
    for (const [sheet, field, rawRow] of invalidCases) {
      expect(() =>
        validateFamilyQuestTable(sheet, [
          FAMILY_QUEST_SHEET_HEADERS[sheet] as string[],
          rawRow,
        ]),
      ).toThrow();
      expect(field).toBeDefined();
    }
    expect(() =>
      validateFamilyQuestTable('Quests', [
        FAMILY_QUEST_SHEET_HEADERS['Quests'] as string[],
      ]),
    ).not.toThrow();
    expect(() =>
      validateFamilyQuestTable('Quests', [
        FAMILY_QUEST_SHEET_HEADERS['Quests'] as string[],
        ['', '', '', '', '', '', '', '', '', '', ''],
      ]),
    ).not.toThrow();
    expect(() =>
      validateFamilyQuestTable('Quests', [
        FAMILY_QUEST_SHEET_HEADERS['Quests'] as string[],
        ['quest-duplicate', '', '', '', '', '', '', '', '', 1, T0],
        ['quest-duplicate', '', '', '', '', '', '', '', '', 1, T0],
      ]),
    ).toThrow(/duplicate primary key/);
  });

  it('validates typings for booleans, integers, strings, JSON and patterns', () => {
    const table = (sheet: string, values: Record<string, SheetCellValue>) => [
      FAMILY_QUEST_SHEET_HEADERS[sheet] as string[],
      rowFor(sheet, values),
    ];
    expect(() =>
      validateFamilyQuestTable(
        'Assets',
        table('Assets', {
          id: 'asset-one',
          purpose: 'cover',
          style: 'rpg',
          theme: 'any',
          version: 1,
          sortOrder: 0,
          enabled: 'yes',
        }),
      ),
    ).toThrow(/boolean/);
    expect(() =>
      validateFamilyQuestTable(
        'Members',
        table('Members', {
          id: 'bad-id',
          displayName: 'Name',
          role: 'admin',
          status: 'active',
          createdAt: T0,
        }),
      ),
    ).toThrow(/invalid format/);
    expect(() =>
      validateFamilyQuestTable(
        'Members',
        table('Members', {
          id: 'member-one',
          displayName: 5,
          role: 'admin',
          status: 'active',
          createdAt: T0,
        }),
      ),
    ).toThrow(/must be text/);
    expect(() =>
      validateFamilyQuestTable(
        'Meta',
        table('Meta', { key: 'key', value: 'value' }),
      ),
    ).not.toThrow();
  });

  it('validates Meta keys, duplicate keys, version, layout, digest and timestamp', () => {
    const cases: readonly (readonly [string, string][])[] = [
      [
        ['schemaVersion', '3'],
        ['layoutName', 'family-quest'],
      ],
      [
        ['schemaVersion', '3'],
        ['layoutName', 'family-quest'],
        ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
        ['initializedAt', T0],
        ['extra', 'x'],
      ],
      [
        ['schemaVersion', '2'],
        ['layoutName', 'family-quest'],
        ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
        ['initializedAt', T0],
      ],
      [
        ['schemaVersion', '3'],
        ['layoutName', 'other'],
        ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
        ['initializedAt', T0],
      ],
      [
        ['schemaVersion', '3'],
        ['layoutName', 'family-quest'],
        ['schemaDigest', '0'.repeat(64)],
        ['initializedAt', T0],
      ],
      [
        ['schemaVersion', '3'],
        ['layoutName', 'family-quest'],
        ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
        ['initializedAt', 'bad'],
      ],
      [
        ['schemaVersion', '3'],
        ['schemaVersion', '3'],
        ['layoutName', 'family-quest'],
        ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
        ['initializedAt', T0],
      ],
    ];
    for (const rows of cases) {
      const tables = minimalTables();
      tables['Meta'] = [
        ['key', 'value'],
        ...rows.map(([key, value]) => [key, value] as SheetCellValue[]),
      ];
      expect(() => validateFamilyQuestSchemaTables(tables)).toThrow();
    }
  });

  it('reads and validates a full schema through the transport', async () => {
    const validated = await validateFamilyQuestSchema(
      transportWith(),
      spreadsheetId,
    );
    expect(validated.schemaVersion).toBe(3);
    const missing = transportWith();
    missing.deleteSheet('Meta');
    await expect(
      validateFamilyQuestSchema(missing, spreadsheetId),
    ).rejects.toThrow(/missing sheet/);
    const extra = transportWith();
    extra.setSheetValues('Legacy', [['id']]);
    await expect(
      validateFamilyQuestSchema(extra, spreadsheetId),
    ).rejects.toThrow(/unexpected sheet/);
  });

  it('detects empty, canonical and incompatible layouts with safe details', async () => {
    const empty = new FakeGoogleSheetsTransport(spreadsheetId);
    await expect(
      detectFamilyQuestSchemaLayout(empty, spreadsheetId),
    ).resolves.toMatchObject({ layout: 'empty' });

    const canonical = transportWith();
    await expect(
      detectFamilyQuestSchemaLayout(canonical, spreadsheetId),
    ).resolves.toMatchObject({ layout: 'canonical-v3' });

    const missingMeta = transportWith();
    missingMeta.deleteSheet('Meta');
    const report = await detectFamilyQuestSchemaLayout(
      missingMeta,
      spreadsheetId,
    );
    expect(report.layout).toBe('incompatible');
    expect(report.tabs.missing).toContain('Meta');
    expect(report.meta.issues).toContain('missing');

    const invalidMeta = transportWith();
    invalidMeta.setSheetValues('Meta', [
      ['key', 'value'],
      ['schemaVersion', '2'],
      ['layoutName', 'other'],
      ['schemaDigest', 'bad'],
      ['initializedAt', 'bad'],
      ['schemaVersion', '3'],
      ['', ''],
      ['bad', 4],
    ]);
    const invalid = await detectFamilyQuestSchemaLayout(
      invalidMeta,
      spreadsheetId,
    );
    expect(invalid.layout).toBe('incompatible');
    expect(invalid.meta.issues).toEqual(
      expect.arrayContaining([
        'duplicate-key:schemaVersion',
        'invalid-value',
        'digest-mismatch',
        'invalid-initializedAt',
        'layout-name-mismatch',
      ]),
    );
    expect(invalid.meta.schemaVersion).toBe(2);
    invalidMeta.setSheetValues('Meta', [
      ['key', 'value'],
      ['schemaVersion', 'bad'],
    ]);
    await expect(
      detectFamilyQuestSchemaLayout(invalidMeta, spreadsheetId),
    ).resolves.toMatchObject({
      meta: { issues: expect.arrayContaining(['invalid-schemaVersion']) },
    });
    invalidMeta.setSheetValues('Meta', [
      ['key', 'value'],
      ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
    ]);
    await expect(
      detectFamilyQuestSchemaLayout(invalidMeta, spreadsheetId),
    ).resolves.toMatchObject({
      meta: {
        issues: expect.arrayContaining([
          'missing-schemaVersion',
          'missing-layoutName',
          'missing-initializedAt',
        ]),
      },
    });
    invalidMeta.setSheetValues('Meta', [
      ['key', 'value'],
      ['schemaVersion', '3'],
      ['layoutName', 'family-quest'],
      ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
      ['initializedAt', T0],
    ]);
    // Incorrect header only on one sheet.
    const target = minimalTables();
    target['Quests'] = [['id', 'title']];
    await expect(
      detectFamilyQuestSchemaLayout(transportWith(target), spreadsheetId),
    ).resolves.toMatchObject({
      layout: 'incompatible',
      headerIssues: [expect.objectContaining({ sheet: 'Quests' })],
    });
  });

  it('validates the complete production-shaped 18-tab fixture with the canonical digest', () => {
    const tables = createProductionShapedFamilyQuestTables();
    const validated = validateFamilyQuestSchemaTables(tables);
    expect(validated.schemaVersion).toBe(3);
    expect(validated.schemaDigest).toBe(FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST);
    expect(Object.keys(validated.tables)).toEqual([
      ...FAMILY_QUEST_SHEET_NAMES,
    ]);
    expect(validated.tables['Characters']).toContainEqual(
      expect.arrayContaining(['luna', '2025-11-02']),
    );
    expect(validated.tables['Quests']).toContainEqual(
      expect.arrayContaining(['lantern-hollow', '2025-11-03']),
    );
    expect(validated.tables['QuestProgress']).toContainEqual(
      expect.arrayContaining([
        'lantern-event-1',
        'imported-completion',
        '2025-11-01',
      ]),
    );
    expect(validated.tables['Adventures']).toContainEqual(
      expect.arrayContaining(['ember-tale-01', '007', '2025-11-05']),
    );
    expect(validated.tables['Assets']).toContainEqual(
      expect.arrayContaining(['lantern-map', 'map', 'pixel-art']),
    );
  });

  it('accepts numeric episode cells without coercing labels and rejects malformed historical values', () => {
    const headers = FAMILY_QUEST_SHEET_HEADERS['Adventures'] as string[];
    const base = [
      'ember-tale-01',
      '007',
      'Title',
      '',
      '',
      '',
      '',
      '',
      '',
      'recorded',
      1,
      '2025-11-05',
      '',
    ];
    expect(
      validateFamilyQuestTable('Adventures', [headers, base]),
    ).toHaveLength(1);
    expect(
      validateFamilyQuestTable('Adventures', [
        headers,
        [...base.slice(0, 1), 7, ...base.slice(2)],
      ]),
    ).toHaveLength(1);
    expect(() =>
      validateFamilyQuestTable('Adventures', [
        headers,
        [...base.slice(0, 1), '7x', ...base.slice(2)],
      ]),
    ).toThrow();
    expect(() =>
      validateFamilyQuestTable('Adventures', [
        headers,
        [...base.slice(0, 1), -1, ...base.slice(2)],
      ]),
    ).toThrow();

    const questHeaders = FAMILY_QUEST_SHEET_HEADERS['Quests'] as string[];
    const quest = [
      'lantern-hollow',
      'Title',
      '',
      'Description',
      '',
      'open',
      '',
      '',
      '',
      1,
      '2025-11-03',
      '',
      '',
    ];
    expect(
      validateFamilyQuestTable('Quests', [questHeaders, quest]),
    ).toHaveLength(1);
    expect(() =>
      validateFamilyQuestTable('Quests', [
        questHeaders,
        [...quest.slice(0, 10), '2025-02-30', '', ''],
      ]),
    ).toThrow();
    expect(() =>
      validateFamilyQuestTable('Quests', [
        questHeaders,
        [...quest.slice(0, 0), 'Bad ID', ...quest.slice(1)],
      ]),
    ).toThrow();
    expect(() =>
      validateFamilyQuestTable('Quests', [
        questHeaders,
        [...quest.slice(0, 0), 'quest-one', ...quest.slice(1)],
      ]),
    ).not.toThrow();
    expect(() =>
      validateFamilyQuestTable('Members', [
        FAMILY_QUEST_SHEET_HEADERS['Members'] as string[],
        ['robin', '', 'Robin', 'admin', 'active', T0],
      ]),
    ).toThrow();

    const progressHeaders = FAMILY_QUEST_SHEET_HEADERS[
      'QuestProgress'
    ] as string[];
    const progress = [
      'lantern-event-1',
      'lantern-hollow',
      'imported-completion',
      'member-sage',
      '2025-11-01',
      'open',
      'completed',
      '',
      '',
      1,
      '',
      '',
    ];
    expect(
      validateFamilyQuestTable('QuestProgress', [progressHeaders, progress]),
    ).toHaveLength(1);
    expect(() =>
      validateFamilyQuestTable('QuestProgress', [
        progressHeaders,
        [...progress.slice(0, 2), 'imported', ...progress.slice(3)],
      ]),
    ).toThrow();
    expect(() =>
      validateFamilyQuestTable('Assets', [
        FAMILY_QUEST_SHEET_HEADERS['Assets'] as string[],
        [
          'lantern-crest',
          'character',
          'luna',
          'screen',
          'crest',
          'any',
          'any',
          '',
          1,
          '',
          0,
          false,
          '',
          '',
          '',
          '',
          '',
        ],
      ]),
    ).not.toThrow();
    expect(() =>
      validateFamilyQuestTable('Prompts', [
        FAMILY_QUEST_SHEET_HEADERS['Prompts'] as string[],
        ['lantern-scene', 'Scene', 'pixel-art', 'Prompt', ''],
      ]),
    ).not.toThrow();
  });

  it('accepts historical quests with blank descriptions and valid objectives', () => {
    const headers = FAMILY_QUEST_SHEET_HEADERS['Quests'] as string[];
    const row = [
      'picnic-2',
      'Picnic in Clover Meadow',
      'Pack a basket and share memories.',
      '',
      '',
      'in-progress',
      '',
      '',
      '',
      1,
      '2025-11-03',
      '',
      '',
    ];
    expect(validateFamilyQuestTable('Quests', [headers, row])).toHaveLength(1);
  });
});
