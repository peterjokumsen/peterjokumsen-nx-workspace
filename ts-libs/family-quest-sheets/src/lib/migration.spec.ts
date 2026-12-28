import {
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_QUEST_REVISIONS,
  parseIsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  migrateFamilyQuestToV2,
  planFamilyQuestMigration,
  rollbackFamilyQuestMigration,
  type FamilyQuestMigrationApplyOptions,
  type FamilyQuestMigrationBackup,
} from './migration';
import {
  FileFamilyQuestMigrationBackupStore,
  FileFamilyQuestMigrationStateStore,
  type FamilyQuestMigrationBackupStore,
  type FamilyQuestMigrationStateStore,
} from './migration-storage';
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
import { FakeGoogleSheetsTransport, type SheetCellValue } from './transport';

const spreadsheetId = 'migration-test-sheet';
const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');

function v1SourceTables(): Record<string, string[][]> {
  const durable: DurableRequestRecord = {
    requestKey: '["member:member-robin","migration-0001"]',
    actorKey: 'member:member-robin',
    idempotencyKey: 'migration-0001',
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
  const transport = new FakeGoogleSheetsTransport(
    spreadsheetId,
    'Migration Test Sheet',
    'staging',
  );
  for (const [name, rows] of Object.entries(tables)) {
    transport.setSheetValues(name, rows);
  }
  return transport;
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function createStores(): Promise<{
  readonly directory: string;
  readonly backupStore: FileFamilyQuestMigrationBackupStore;
  readonly stateStore: FileFamilyQuestMigrationStateStore;
  readonly fresh: () => {
    readonly backupStore: FileFamilyQuestMigrationBackupStore;
    readonly stateStore: FileFamilyQuestMigrationStateStore;
  };
}> {
  const directory = await mkdtemp(join(tmpdir(), 'fq-migration-'));
  temporaryDirectories.push(directory);
  return {
    directory,
    backupStore: new FileFamilyQuestMigrationBackupStore(directory),
    stateStore: new FileFamilyQuestMigrationStateStore(directory),
    fresh: () => ({
      backupStore: new FileFamilyQuestMigrationBackupStore(directory),
      stateStore: new FileFamilyQuestMigrationStateStore(directory),
    }),
  };
}

function applyOptions(
  transport: FakeGoogleSheetsTransport,
  stores: {
    readonly backupStore: FamilyQuestMigrationBackupStore;
    readonly stateStore: FamilyQuestMigrationStateStore;
  },
  overrides: Partial<FamilyQuestMigrationApplyOptions> = {},
): FamilyQuestMigrationApplyOptions {
  return {
    transport,
    spreadsheetId,
    environment: 'staging',
    backupStore: stores.backupStore,
    stateStore: stores.stateStore,
    serializer: createInMemoryWriteSerializer(),
    clock: { now: () => T0 },
    ...overrides,
  };
}

function serializeTables(
  tables: Readonly<Record<string, readonly (readonly SheetCellValue[])[]>>,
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
): Promise<Record<string, SheetCellValue[][]>> {
  return transport
    .batchGetValues(
      spreadsheetId,
      Object.keys(headers).map((n) => n),
    )
    .then((ranges) => {
      const result: Record<string, SheetCellValue[][]> = {};
      ranges.forEach((range, index) => {
        const name = Object.keys(headers)[index] as string;
        const width = headers[name]?.length ?? 0;
        const rows = (range.values ?? []).map((row) => [
          ...row.slice(0, width),
          ...new Array<SheetCellValue>(Math.max(0, width - row.length)).fill(
            '',
          ),
        ]);
        result[name] = rows;
      });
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
      '["member:member-robin","migration-0001"]',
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
    const stores = await createStores();
    const options = applyOptions(transport, stores);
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
    const stores = await createStores();
    await expect(
      migrateFamilyQuestToV2(applyOptions(transport, stores)),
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
      migrateFamilyQuestToV2(applyOptions(progressTransport, stores)),
    ).rejects.toThrow(/unresolved legacy row/);
  });

  it('rejects tampered backups and rolls back partial write failures', async () => {
    const sourceTables = v1SourceTables();
    const transport = seedTransport(sourceTables);
    const stores = await createStores();
    const options = applyOptions(transport, stores);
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
    const partialOptions = applyOptions(partialTransport, stores);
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
    const metaOptions = applyOptions(metaTransport, stores);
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

  it('validates relationships during dry-run and requires a durable private backup before mutation', async () => {
    const broken = v1SourceTables();
    const characters = broken['Characters'] as string[][];
    const brokenCharacter = [...(characters[1] as string[])];
    brokenCharacter[1] = 'member-missing';
    characters[1] = brokenCharacter;
    const brokenTransport = seedTransport(broken);
    const brokenWrites = jest.spyOn(brokenTransport, 'batchUpdateValues');
    const brokenSheets = jest.spyOn(brokenTransport, 'batchUpdateSpreadsheet');
    const brokenPlan = await planFamilyQuestMigration({
      transport: brokenTransport,
      spreadsheetId,
      clock: { now: () => T0 },
    });
    expect(brokenPlan.unresolved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tab: 'Characters',
          code: 'validation-failure',
          field: 'Characters.memberId',
        }),
      ]),
    );
    const brokenStores = await createStores();
    await expect(
      migrateFamilyQuestToV2(applyOptions(brokenTransport, brokenStores)),
    ).rejects.toThrow(/unresolved legacy row/);
    expect(brokenWrites).not.toHaveBeenCalled();
    expect(brokenSheets).not.toHaveBeenCalled();

    const sourceTables = v1SourceTables();
    const transport = seedTransport(sourceTables);
    const writeSpy = jest.spyOn(transport, 'batchUpdateValues');
    const sheetSpy = jest.spyOn(transport, 'batchUpdateSpreadsheet');
    const failingStores = {
      backupStore: {
        save: jest.fn(async () => {
          throw new Error('backup storage unavailable');
        }),
        load: jest.fn(async () => undefined),
      },
      stateStore: {
        load: jest.fn(async () => undefined),
        save: jest.fn(async () => undefined),
        clear: jest.fn(async () => undefined),
      },
    };
    await expect(
      migrateFamilyQuestToV2({
        transport,
        spreadsheetId,
        environment: 'staging',
        backupStore: failingStores.backupStore,
        stateStore: failingStores.stateStore,
        serializer: createInMemoryWriteSerializer(),
        clock: { now: () => T0 },
      }),
    ).rejects.toThrow(/backup storage unavailable/);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(sheetSpy).not.toHaveBeenCalled();
    expect(failingStores.stateStore.save).not.toHaveBeenCalled();

    const tamperingStores = await createStores();
    const tamperBackupStore: FamilyQuestMigrationBackupStore = {
      save: (backupId, backup) =>
        tamperingStores.backupStore.save(backupId, backup),
      load: async (backupId) => {
        const loaded = await tamperingStores.backupStore.load(backupId);
        if (loaded === undefined) {
          return undefined;
        }
        return {
          ...loaded,
          tables: {
            ...loaded.tables,
            Members: [...(loaded.tables['Members'] ?? []), ['tampered']],
          },
        };
      },
    };
    await expect(
      migrateFamilyQuestToV2({
        transport,
        spreadsheetId,
        environment: 'staging',
        backupStore: tamperBackupStore,
        stateStore: tamperingStores.stateStore,
        serializer: createInMemoryWriteSerializer(),
        clock: { now: () => T0 },
      }),
    ).rejects.toThrow(/checksum does not match/);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(sheetSpy).not.toHaveBeenCalled();

    const privateStores = await createStores();
    const privateTransport = seedTransport(v1SourceTables());
    const result = await migrateFamilyQuestToV2(
      applyOptions(privateTransport, privateStores),
    );
    expect(result.backup).toMatchObject({
      environment: 'staging',
      spreadsheetId,
    });
    expect(result.backup?.backupId).toBeTruthy();
    const files = await readdir(privateStores.directory);
    const backupFile = files.find((name) => name.startsWith('backup-'));
    const stateFile = files.find((name) => name.startsWith('state-'));
    expect(backupFile).toBeDefined();
    expect(stateFile).toBeDefined();
    for (const file of [backupFile, stateFile]) {
      const info = await stat(join(privateStores.directory, file as string));
      expect(info.mode & 0o077).toBe(0);
    }
  });

  it('rejects cross-environment and cross-spreadsheet backups and protects unrelated or later changes', async () => {
    const stores = await createStores();
    const transport = seedTransport(v1SourceTables());
    const options = applyOptions(transport, stores);
    const migrated = await migrateFamilyQuestToV2(options);
    const backup = migrated.backup as FamilyQuestMigrationBackup;

    const productionTransport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'Migration Production Sheet',
      'production',
    );
    for (const [name, rows] of Object.entries(v1SourceTables())) {
      productionTransport.setSheetValues(name, rows);
    }
    const productionWrites = jest.spyOn(
      productionTransport,
      'batchUpdateValues',
    );
    await expect(
      rollbackFamilyQuestMigration(
        applyOptions(productionTransport, stores, {
          environment: 'production',
        }),
        backup,
      ),
    ).rejects.toThrow(/different environment or spreadsheet/);
    expect(productionWrites).not.toHaveBeenCalled();

    await expect(
      rollbackFamilyQuestMigration(
        applyOptions(transport, stores, { spreadsheetId: 'other-sheet' }),
        backup,
      ),
    ).rejects.toThrow(/different environment or spreadsheet/);

    transport.setSheetValues('Notes', [['note'], ['Keep this unrelated tab']]);
    await rollbackFamilyQuestMigration(options, backup);
    expect(transport.readSheet('Notes')).toEqual([
      ['note'],
      ['Keep this unrelated tab'],
    ]);
    expect(
      (await detectFamilyQuestSchemaLayout(transport, spreadsheetId)).layout,
    ).toBe('repository-v1');

    const modifiedStores = await createStores();
    const modifiedTransport = seedTransport(v1SourceTables());
    const modifiedOptions = applyOptions(modifiedTransport, modifiedStores);
    const modifiedMigration = await migrateFamilyQuestToV2(modifiedOptions);
    const questRows = modifiedTransport.readSheet('Quests');
    const changedRow = [...(questRows[1] as SheetCellValue[])];
    changedRow[1] = 'Subsequent title';
    questRows[1] = changedRow;
    modifiedTransport.setSheetValues('Quests', questRows);
    await expect(
      rollbackFamilyQuestMigration(
        modifiedOptions,
        modifiedMigration.backup as FamilyQuestMigrationBackup,
      ),
    ).rejects.toThrow(/rollback conflict on sheet Quests/);
    expect(modifiedTransport.readSheet('Quests')[1]?.[1]).toBe(
      'Subsequent title',
    );
    expect(
      (await detectFamilyQuestSchemaLayout(modifiedTransport, spreadsheetId))
        .layout,
    ).toBe('target-v2');

    const introducedStores = await createStores();
    const introducedTransport = seedTransport(v1SourceTables());
    const introducedOptions = applyOptions(
      introducedTransport,
      introducedStores,
    );
    const introducedMigration = await migrateFamilyQuestToV2(introducedOptions);
    const guideRows = introducedTransport.readSheet('GuideBlocks');
    introducedTransport.setSheetValues('GuideBlocks', [
      ...guideRows,
      ['guide-later', 1, '# Later', 'page', 1],
    ]);
    await expect(
      rollbackFamilyQuestMigration(
        introducedOptions,
        introducedMigration.backup as FamilyQuestMigrationBackup,
      ),
    ).rejects.toThrow(/rollback conflict on sheet GuideBlocks/);
    expect(introducedTransport.readSheet('GuideBlocks')).toHaveLength(2);
  });

  it('recovers interrupted migrations from fresh instances after rollback failures and ambiguous writes', async () => {
    const stores = await createStores();
    const transport = seedTransport(v1SourceTables());
    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 3,
      match: (data) => data.some((item) => item.range === 'QuestMilestones!A1'),
    });
    transport.queueBatchUpdateValuesFailure('before');
    const options = applyOptions(transport, stores);
    await expect(migrateFamilyQuestToV2(options)).rejects.toThrow(
      /rollback could not be verified/,
    );
    const failedState = await stores.stateStore.load('staging', spreadsheetId);
    expect(failedState?.phase).toBe('rollback-failed');
    expect(failedState?.backupId).toBeTruthy();

    const freshStores = stores.fresh();
    const freshOptions = applyOptions(transport, freshStores);
    const recovered = await migrateFamilyQuestToV2(freshOptions);
    expect(recovered.migrated).toBe(true);
    expect(recovered.fromLayout).toBe('repository-v1');
    await expect(
      validateFamilyQuestV2Schema(transport, spreadsheetId),
    ).resolves.toMatchObject({ schemaVersion: 2 });
    expect(
      (await freshStores.stateStore.load('staging', spreadsheetId))?.phase,
    ).toBe('completed');

    const ambiguousStores = await createStores();
    const ambiguousTransport = seedTransport(v1SourceTables());
    ambiguousTransport.queueBatchUpdateValuesFailure('after', {
      match: (data) => data.some((item) => item.range === 'Characters!A1'),
    });
    const ambiguousOptions = applyOptions(ambiguousTransport, ambiguousStores);
    await expect(migrateFamilyQuestToV2(ambiguousOptions)).rejects.toThrow(
      /ambiguous/,
    );
    expect(
      (await detectFamilyQuestSchemaLayout(ambiguousTransport, spreadsheetId))
        .layout,
    ).toBe('repository-v1');
    await expect(
      ambiguousStores.stateStore.load('staging', spreadsheetId),
    ).resolves.toBeUndefined();
    const retried = await migrateFamilyQuestToV2(
      applyOptions(ambiguousTransport, ambiguousStores),
    );
    expect(retried.migrated).toBe(true);

    const rollbackStores = await createStores();
    const rollbackTransport = seedTransport(v1SourceTables());
    const rollbackOptions = applyOptions(rollbackTransport, rollbackStores);
    const migration = await migrateFamilyQuestToV2(rollbackOptions);
    rollbackTransport.queueBatchUpdateValuesFailure('before', {
      match: (data) => data.some((item) => item.range === 'Members!A1'),
    });
    await expect(
      rollbackFamilyQuestMigration(
        rollbackOptions,
        migration.backup as FamilyQuestMigrationBackup,
      ),
    ).rejects.toThrow(/failed before apply/);
    expect(
      (await rollbackStores.stateStore.load('staging', spreadsheetId))?.phase,
    ).toBe('rollback-failed');
    const retryStores = rollbackStores.fresh();
    await rollbackFamilyQuestMigration(
      applyOptions(rollbackTransport, retryStores),
      migration.backup as FamilyQuestMigrationBackup,
    );
    expect(
      (await detectFamilyQuestSchemaLayout(rollbackTransport, spreadsheetId))
        .layout,
    ).toBe('repository-v1');
    expect(
      await retryStores.stateStore.load('staging', spreadsheetId),
    ).toBeUndefined();
  });

  it('aborts if source rows change after backup and preserves internal blank rows on rollback', async () => {
    const changedStores = await createStores();
    const changedTransport = seedTransport(v1SourceTables());
    let mutated = false;
    const mutatingBackupStore: FamilyQuestMigrationBackupStore = {
      save: async (backupId, backup) => {
        await changedStores.backupStore.save(backupId, backup);
        if (!mutated) {
          mutated = true;
          const rows = changedTransport.readSheet('Quests');
          const row = [...(rows[1] as SheetCellValue[])];
          row[1] = 'Edited after backup';
          rows[1] = row;
          changedTransport.setSheetValues('Quests', rows);
        }
      },
      load: (backupId) => changedStores.backupStore.load(backupId),
    };
    const writeSpy = jest.spyOn(changedTransport, 'batchUpdateValues');
    const sheetSpy = jest.spyOn(changedTransport, 'batchUpdateSpreadsheet');
    await expect(
      migrateFamilyQuestToV2(
        applyOptions(changedTransport, changedStores, {
          backupStore: mutatingBackupStore,
        }),
      ),
    ).rejects.toThrow(/changed after backup/);
    expect(changedTransport.readSheet('Quests')[1]?.[1]).toBe(
      'Edited after backup',
    );
    expect(writeSpy).not.toHaveBeenCalled();
    expect(sheetSpy).not.toHaveBeenCalled();
    expect(
      await changedStores.stateStore.load('staging', spreadsheetId),
    ).toBeUndefined();

    const blankTables = v1SourceTables();
    const characterRows = blankTables['Characters'] as SheetCellValue[][];
    characterRows.splice(2, 0, []);
    const blankTransport = seedTransport(blankTables);
    const blankStores = await createStores();
    const blankOptions = applyOptions(blankTransport, blankStores);
    const result = await migrateFamilyQuestToV2(blankOptions);
    expect(result.migrated).toBe(true);
    await rollbackFamilyQuestMigration(
      blankOptions,
      result.backup as FamilyQuestMigrationBackup,
    );
    const [characters] = await blankTransport.batchGetValues(spreadsheetId, [
      'Characters',
    ]);
    expect(characters?.values).toHaveLength(5);
    expect(characters?.values?.[2]?.every((cell) => cell === '')).toBe(true);
    expect(characters?.values?.[1]?.[0]).toBe('character-luna');
    expect(characters?.values?.[3]?.[0]).toBe('character-bramble');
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
    const stores = await createStores();
    await expect(
      migrateFamilyQuestToV2(
        applyOptions(v1Transport, stores, { serializer: undefined }),
      ),
    ).rejects.toThrow(/single-writer serializer/);
  });
});
