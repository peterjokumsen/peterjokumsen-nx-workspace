import {
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_QUEST_REVISIONS,
  parseIsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import {
  migrateFamilyQuestToV2,
  planFamilyQuestMigration,
  rollbackFamilyQuestMigration,
  type FamilyQuestMigrationBackup,
} from './migration';
import {
  encodeCharacterRow,
  encodeInvitationRow,
  encodeMemberRow,
  encodeQuestRevisionRow,
  encodeQuestRow,
  encodeRequestRow,
  type DurableRequestRecord,
} from './rows';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_HEADERS,
} from './schema';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  loadCanonicalFamilyQuestSchemaContract,
  sha256Hex,
} from './schema-contract';
import {
  detectFamilyQuestSchemaLayout,
  validateFamilyQuestV2Schema,
  validateFamilyQuestV2Tables,
} from './schema-v2-validation';
import { createInMemoryWriteSerializer } from './serializer';
import { FakeGoogleSheetsTransport } from './transport';

const spreadsheetId = 'migration-test-sheet';
const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');

function v1SourceTables(): Record<string, string[][]> {
  const durable: DurableRequestRecord = {
    requestKey: '["member:member-robin","migration-key-1"]',
    actorKey: 'member:member-robin',
    idempotencyKey: 'migration-key-1',
    operation: 'transitionQuest',
    fingerprint: '{"operation":"transitionQuest"}',
    status: 'completed',
    createdAt: T0,
    updatedAt: T0,
    result: { accepted: true },
  };
  return {
    Meta: [
      ['key', 'value'],
      ['schemaVersion', '1'],
      ['initializedAt', T0],
    ],
    Members: [
      [...FAMILY_QUEST_SHEET_HEADERS.Members],
      ...SYNTHETIC_MEMBERS.map((member) =>
        encodeMemberRow({
          member,
          identity: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id],
        }),
      ),
    ],
    Characters: [
      [...FAMILY_QUEST_SHEET_HEADERS.Characters],
      ...SYNTHETIC_CHARACTERS.map((character) => encodeCharacterRow(character)),
    ],
    Quests: [
      [...FAMILY_QUEST_SHEET_HEADERS.Quests],
      ...SYNTHETIC_FAMILY_QUESTS.map((quest) => encodeQuestRow(quest)),
    ],
    QuestProgress: [[...FAMILY_QUEST_SHEET_HEADERS.QuestProgress]],
    Revisions: [
      [...FAMILY_QUEST_SHEET_HEADERS.Revisions],
      ...SYNTHETIC_QUEST_REVISIONS.map((revision) =>
        encodeQuestRevisionRow(revision),
      ),
    ],
    Invitations: [
      [...FAMILY_QUEST_SHEET_HEADERS.Invitations],
      encodeInvitationRow(SYNTHETIC_INVITATIONS[0]),
    ],
    Assets: [[...FAMILY_QUEST_SHEET_HEADERS.Assets]],
    Requests: [
      [...FAMILY_QUEST_SHEET_HEADERS.Requests],
      encodeRequestRow(durable),
    ],
  };
}

function legacySourceTables(): Record<string, string[][]> {
  const contract = loadCanonicalFamilyQuestSchemaContract().contract;
  const tables: Record<string, string[][]> = {};
  for (const [name, headers] of Object.entries(contract.baseline.sheets)) {
    tables[name] = [[...headers]];
  }
  const character = SYNTHETIC_CHARACTERS[0];
  const baselineCharacterRow = [
    character.id,
    character.name,
    character.title,
    'Keeper',
    'Summary',
    'Beacon',
    'Lamp',
    'Naps',
    'Green cloak',
    'Find the orchard',
    'canon',
    '1',
    T0,
    'block-character',
  ];
  tables['Characters']?.push(baselineCharacterRow);
  const memberRow = [
    SYNTHETIC_MEMBERS[0].id,
    'github:synthetic-robin',
    SYNTHETIC_MEMBERS[0].displayName,
    SYNTHETIC_MEMBERS[0].role,
    SYNTHETIC_MEMBERS[0].status,
    T0,
    '',
  ];
  tables['Members']?.push(memberRow);
  return tables;
}

function seedTransport(
  tables: Record<string, string[][]>,
): FakeGoogleSheetsTransport {
  const transport = new FakeGoogleSheetsTransport(spreadsheetId);
  for (const [name, rows] of Object.entries(tables)) {
    transport.setSheetValues(name, rows);
  }
  return transport;
}

function serializeTables(
  tables: Readonly<Record<string, readonly (readonly string[])[]>>,
): string {
  return JSON.stringify(
    Object.keys(tables)
      .sort()
      .map((name) => [name, tables[name]]),
  );
}

function readNormalizedSource(
  transport: FakeGoogleSheetsTransport,
  headers: Readonly<Record<string, readonly string[]>>,
): Promise<Record<string, string[][]>> {
  return transport
    .batchGetValues(
      spreadsheetId,
      Object.keys(headers).map((n) => `${n}!A1:Z`),
    )
    .then((ranges) => {
      const result: Record<string, string[][]> = {};
      for (const range of ranges) {
        const name = range.range.split('!')[0] as string;
        const width = headers[name]?.length ?? 0;
        const rows = (range.values ?? []).map((row) => [
          ...row.slice(0, width),
          ...new Array<string>(Math.max(0, width - row.length)).fill(''),
        ]);
        result[name] = rows;
      }
      return result;
    });
}

describe('Family Quest offline v2 migration', () => {
  it('produces a deterministic dry-run plan without mutating repository-v1 data', async () => {
    const sourceTables = v1SourceTables();
    const transport = seedTransport(sourceTables);
    const writeSpy = jest.spyOn(transport, 'batchUpdateValues');
    const sheetSpy = jest.spyOn(transport, 'batchUpdateSpreadsheet');

    const plan = await planFamilyQuestMigration({
      transport,
      spreadsheetId,
      clock: { now: () => T0 },
    });
    expect(writeSpy).not.toHaveBeenCalled();
    expect(sheetSpy).not.toHaveBeenCalled();
    expect(plan.sourceLayout).toBe('repository-v1');
    expect(plan.sourceSchemaVersion).toBe(1);
    expect(plan.targetSchemaVersion).toBe(2);
    expect(plan.unresolved).toEqual([]);
    expect(plan.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(plan.notices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tab: 'Characters',
          code: 'defaulted-initial-revision',
          field: 'revision',
        }),
        expect.objectContaining({
          tab: 'MutationJournal',
          code: 'hashed-legacy-fingerprint',
          field: 'fingerprint',
        }),
        expect.objectContaining({
          tab: 'Requests',
          code: 'mapped-to-mutation-journal',
        }),
      ]),
    );
    for (const [name, headers] of Object.entries(
      FAMILY_QUEST_V2_SHEET_HEADERS,
    )) {
      expect(
        plan.tables[name as keyof typeof FAMILY_QUEST_V2_SHEET_HEADERS][0],
      ).toEqual([...headers]);
    }
    expect(plan.tables.Characters).toHaveLength(4);
    expect(plan.tables.Characters[1]?.[11]).toBe('1');
    expect(plan.tables.Characters[1]?.[14]).toBe(
      SYNTHETIC_CHARACTERS[0].memberId,
    );
    expect(plan.tables.Members).toHaveLength(5);
    expect(plan.tables.Members[1]?.[1]).toBe('');
    expect(plan.tables.Members[1]?.[7]).toBe('github');
    expect(plan.tables.Members[1]?.[8]).toBe('synthetic-robin');
    expect(plan.tables.Quests).toHaveLength(4);
    expect(plan.tables.Revisions).toHaveLength(4);
    expect(plan.tables.Invitations).toHaveLength(2);
    expect(plan.tables.Requests).toEqual([
      [...FAMILY_QUEST_V2_SHEET_HEADERS.Requests],
    ]);
    expect(plan.tables.MutationJournal).toHaveLength(2);
    expect(plan.tables.MutationJournal[1]?.[0]).toBe(
      '["member:member-robin","migration-key-1"]',
    );
    expect(plan.tables.MutationJournal[1]?.[4]).toBe(
      sha256Hex('{"operation":"transitionQuest"}'),
    );
    expect(plan.tables.Meta).toEqual([
      ['key', 'value'],
      ['schemaVersion', '2'],
      ['layoutName', 'family-quest'],
      ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
      ['initializedAt', T0],
    ]);
    expect(() => validateFamilyQuestV2Tables(plan.tables)).not.toThrow();
  });

  it('applies migration idempotently, writes Meta last and can roll back to the backup', async () => {
    const sourceTables = v1SourceTables();
    const transport = seedTransport(sourceTables);
    const serializer = createInMemoryWriteSerializer();
    const options = {
      transport,
      spreadsheetId,
      serializer,
      clock: { now: () => T0 },
    };
    const plan = await planFamilyQuestMigration({
      transport,
      spreadsheetId,
      clock: { now: () => T0 },
    });
    const writeSpy = jest.spyOn(transport, 'batchUpdateValues');

    const result = await migrateFamilyQuestToV2(options);
    expect(result.migrated).toBe(true);
    expect(result.schemaVersion).toBe(2);
    expect(result.fromLayout).toBe('repository-v1');
    expect(result.fromSchemaVersion).toBe(1);
    expect(result.backup).not.toBeNull();
    expect(result.backup?.sourceLayout).toBe('repository-v1');
    expect(result.backup?.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.readbackChecksumSha256).toBe(plan.checksumSha256);
    const callRanges = writeSpy.mock.calls.map((call) =>
      (call[1] as readonly { range: string }[]).map((update) => update.range),
    );
    expect(callRanges).toHaveLength(2);
    expect(callRanges[0]).not.toContain('Meta!A1');
    expect(callRanges[1]).toEqual(['Meta!A1']);
    await expect(
      validateFamilyQuestV2Schema(transport, spreadsheetId),
    ).resolves.toMatchObject({ schemaVersion: 2 });
    const afterMigration = await detectFamilyQuestSchemaLayout(
      transport,
      spreadsheetId,
    );
    expect(afterMigration.layout).toBe('target-v2');
    expect(transport.readSheet('MutationJournal')).toHaveLength(2);

    writeSpy.mockClear();
    const second = await migrateFamilyQuestToV2(options);
    expect(second.migrated).toBe(false);
    expect(second.backup).toBeNull();
    expect(second.fromLayout).toBe('target-v2');
    expect(second.readbackChecksumSha256).toBe(result.readbackChecksumSha256);
    expect(writeSpy).not.toHaveBeenCalled();

    const backup = result.backup as FamilyQuestMigrationBackup;
    await rollbackFamilyQuestMigration(options, backup);
    const rolledBack = await detectFamilyQuestSchemaLayout(
      transport,
      spreadsheetId,
    );
    expect(rolledBack.layout).toBe('repository-v1');
    expect(rolledBack.schemaVersion).toBe(1);
    const expectedSourceHeaders = {
      Meta: FAMILY_QUEST_SHEET_HEADERS.Meta,
      Members: FAMILY_QUEST_SHEET_HEADERS.Members,
      Characters: FAMILY_QUEST_SHEET_HEADERS.Characters,
      Quests: FAMILY_QUEST_SHEET_HEADERS.Quests,
      QuestProgress: FAMILY_QUEST_SHEET_HEADERS.QuestProgress,
      Revisions: FAMILY_QUEST_SHEET_HEADERS.Revisions,
      Invitations: FAMILY_QUEST_SHEET_HEADERS.Invitations,
      Assets: FAMILY_QUEST_SHEET_HEADERS.Assets,
      Requests: FAMILY_QUEST_SHEET_HEADERS.Requests,
    };
    const restored = await readNormalizedSource(
      transport,
      expectedSourceHeaders,
    );
    expect(serializeTables(restored)).toBe(serializeTables(sourceTables));
  });

  it('reports unresolved legacy rows and refuses to mutate the spreadsheet', async () => {
    const legacyTables = legacySourceTables();
    const transport = seedTransport(legacyTables);
    const plan = await planFamilyQuestMigration({
      transport,
      spreadsheetId,
      clock: { now: () => T0 },
    });
    expect(plan.sourceLayout).toBe('legacy-live-17-tab');
    expect(plan.sourceSchemaVersion).toBeNull();
    expect(plan.unresolved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tab: 'Members',
          rowNumber: 2,
          code: 'unresolved-row',
        }),
      ]),
    );
    expect(plan.unresolved.some((issue) => issue.tab === 'Characters')).toBe(
      false,
    );
    const before = serializeTables(
      Object.fromEntries(
        (await transport.getSpreadsheet(spreadsheetId)).sheets.map((sheet) => [
          sheet.properties.title,
          transport.readSheet(sheet.properties.title),
        ]),
      ),
    );
    const serializer = createInMemoryWriteSerializer();
    await expect(
      migrateFamilyQuestToV2({ transport, spreadsheetId, serializer }),
    ).rejects.toThrow(/unresolved legacy row/);
    const after = serializeTables(
      Object.fromEntries(
        (await transport.getSpreadsheet(spreadsheetId)).sheets.map((sheet) => [
          sheet.properties.title,
          transport.readSheet(sheet.properties.title),
        ]),
      ),
    );
    expect(after).toBe(before);

    const v1WithProgress = v1SourceTables();
    v1WithProgress['QuestProgress']?.push([
      'progress-quest-picnic-meadow-1',
      'quest-picnic-meadow',
      '1',
      'started',
      'member-sage',
      T0,
      'Legacy note',
    ]);
    const progressTransport = seedTransport(v1WithProgress);
    const progressPlan = await planFamilyQuestMigration({
      transport: progressTransport,
      spreadsheetId,
    });
    expect(progressPlan.unresolved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tab: 'QuestProgress',
          rowNumber: 2,
          code: 'unresolved-row',
          field: 'progressEvent.previousStatus',
        }),
      ]),
    );
    await expect(
      migrateFamilyQuestToV2({
        transport: progressTransport,
        spreadsheetId,
        serializer,
      }),
    ).rejects.toThrow(/unresolved legacy row/);
  });

  it('rejects tampered backups and rolls back partial write failures', async () => {
    const sourceTables = v1SourceTables();
    const transport = seedTransport(sourceTables);
    const serializer = createInMemoryWriteSerializer();
    const options = {
      transport,
      spreadsheetId,
      serializer,
      clock: { now: () => T0 },
    };
    const result = await migrateFamilyQuestToV2(options);
    const backup = result.backup as FamilyQuestMigrationBackup;
    const tampered: FamilyQuestMigrationBackup = {
      ...backup,
      tables: {
        ...backup.tables,
        Members: backup.tables['Members']?.map((row, index) =>
          index === 1 ? [...row, 'tampered'] : row,
        ) as string[][],
      },
    };
    await expect(
      rollbackFamilyQuestMigration(options, tampered),
    ).rejects.toThrow(/checksum does not match/);
    expect(
      (await detectFamilyQuestSchemaLayout(transport, spreadsheetId)).layout,
    ).toBe('target-v2');

    const partialTransport = seedTransport(sourceTables);
    const partialOptions = {
      transport: partialTransport,
      spreadsheetId,
      serializer: createInMemoryWriteSerializer(),
      clock: { now: () => T0 },
    };
    partialTransport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 1,
    });
    await expect(migrateFamilyQuestToV2(partialOptions)).rejects.toThrow();
    const partialRolledBack = await detectFamilyQuestSchemaLayout(
      partialTransport,
      spreadsheetId,
    );
    expect(partialRolledBack.layout).toBe('repository-v1');

    const metaTransport = seedTransport(sourceTables);
    const metaOptions = {
      transport: metaTransport,
      spreadsheetId,
      serializer: createInMemoryWriteSerializer(),
      clock: { now: () => T0 },
    };
    metaTransport.queueBatchUpdateValuesFailure('after', {
      match: (updates) => updates.some((update) => update.range === 'Meta!A1'),
    });
    await expect(migrateFamilyQuestToV2(metaOptions)).rejects.toThrow();
    const metaRolledBack = await detectFamilyQuestSchemaLayout(
      metaTransport,
      spreadsheetId,
    );
    expect(metaRolledBack.layout).toBe('repository-v1');
  });

  it('refuses non-migratable layouts and requires a serializer', async () => {
    const targetTransport = seedTransport({
      ...Object.fromEntries(
        Object.entries(FAMILY_QUEST_V2_SHEET_HEADERS).map(([name, headers]) => [
          name,
          [headers],
        ]),
      ),
      Meta: [
        ['key', 'value'],
        ['schemaVersion', '2'],
        ['layoutName', 'family-quest'],
        ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
        ['initializedAt', T0],
      ],
    });
    await expect(
      planFamilyQuestMigration({
        transport: targetTransport,
        spreadsheetId,
      }),
    ).rejects.toThrow(/not a migratable source/);

    const v1Transport = seedTransport(v1SourceTables());
    await expect(
      migrateFamilyQuestToV2({ transport: v1Transport, spreadsheetId }),
    ).rejects.toThrow(/single-writer serializer/);
  });
});
