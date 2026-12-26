import {
  DomainValidationError,
  createDeterministicClock,
} from '@peterjokumsen/family-quest/domain';
import { exportFamilyQuestBackup, restoreFamilyQuestBackup } from './backup';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  initializeFamilyQuestSchema,
  readFamilyQuestSheetTables,
} from './schema';
import { seedFamilyQuestSheets } from './seed';
import { createInMemoryWriteSerializer } from './serializer';
import { FakeGoogleSheetsTransport } from './transport';

const spreadsheetId = 'backup-test-sheet';

async function createSeededOptions() {
  const transport = new FakeGoogleSheetsTransport(spreadsheetId);
  const serializer = createInMemoryWriteSerializer();
  const options = { transport, spreadsheetId, serializer };
  await initializeFamilyQuestSchema(options);
  await seedFamilyQuestSheets(options);
  return options;
}

describe('Family Quest Sheets backup and restore', () => {
  it('exports a versioned checksum-protected backup and restores it after direct-edit corruption', async () => {
    const options = await createSeededOptions();
    const backup = await exportFamilyQuestBackup({
      ...options,
      clock: createDeterministicClock('2026-04-01T00:00:00.000Z'),
    });
    expect(backup.schemaVersion).toBe(1);
    expect(backup.exportedAt).toBe('2026-04-01T00:00:00.000Z');
    expect(backup.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(backup.tables.Members).toHaveLength(5);
    expect(backup.tables.Quests).toHaveLength(4);

    const defaultClockBackup = await exportFamilyQuestBackup({
      transport: options.transport,
      spreadsheetId,
    });
    expect(defaultClockBackup.exportedAt).toBe('2026-01-10T00:00:00.000Z');

    // Simulate an invalid direct edit that breaks a row.
    const corruptQuests = options.transport.readSheet('Quests');
    corruptQuests[1] = [corruptQuests[1]?.[0] as string, 'corrupted'];
    options.transport.setSheetValues('Quests', corruptQuests);
    await expect(
      readFamilyQuestSheetTables(options.transport, spreadsheetId, ['Quests']),
    ).resolves.toBeTruthy();
    const repositoryQuests = backup.tables.Quests;
    expect(repositoryQuests).toBeDefined();

    const restored = await restoreFamilyQuestBackup(options, backup);
    expect(restored).toEqual({
      schemaVersion: 1,
      restoredSheets: Object.keys(backup.tables),
    });
    expect(options.transport.readSheet('Quests')).toEqual(backup.tables.Quests);
    expect(
      (
        await readFamilyQuestSheetTables(options.transport, spreadsheetId, [
          'Quests',
        ])
      ).Quests,
    ).toEqual(backup.tables.Quests);
  });

  it('restores a smaller backup into a populated sheet without retaining stale rows', async () => {
    const options = await createSeededOptions();
    const backup = await exportFamilyQuestBackup(options);
    options.transport.setSheetValues('Members', [
      ...backup.tables.Members,
      [
        'member-extra',
        'Extra',
        'member',
        'active',
        '2026-01-01T00:00:00.000Z',
        'github',
        'synthetic-extra',
      ],
    ]);
    expect(options.transport.readSheet('Members')).toHaveLength(6);

    await restoreFamilyQuestBackup(options, backup);
    expect(options.transport.readSheet('Members')).toHaveLength(6);
    const restoredTables = await readFamilyQuestSheetTables(
      options.transport,
      spreadsheetId,
      ['Members'],
    );
    expect(restoredTables.Members).toEqual(backup.tables.Members);
  });

  it('fails closed when restore readback does not match the backup', async () => {
    const options = await createSeededOptions();
    const backup = await exportFamilyQuestBackup(options);
    const originalWrite = options.transport.batchUpdateValues.bind(
      options.transport,
    );
    jest
      .spyOn(options.transport, 'batchUpdateValues')
      .mockImplementation(async (...args) => {
        await originalWrite(...args);
        options.transport.setSheetValues('Members', [
          backup.tables.Members[0] as string[],
          ['corrupt', '', '', '', '', '', ''],
        ]);
      });
    await expect(restoreFamilyQuestBackup(options, backup)).rejects.toThrow(
      /restore readback validation failed/,
    );
  });

  it('retries a partial restore failure and then validates readback', async () => {
    const options = await createSeededOptions();
    const backup = await exportFamilyQuestBackup(options);
    const originalWrite = options.transport.batchUpdateValues.bind(
      options.transport,
    );
    let failedOnce = false;
    jest
      .spyOn(options.transport, 'batchUpdateValues')
      .mockImplementation(async (...args) => {
        if (!failedOnce) {
          failedOnce = true;
          await originalWrite(...args);
          throw new Error('ambiguous restore failure');
        }
        await originalWrite(...args);
      });

    await expect(restoreFamilyQuestBackup(options, backup)).rejects.toThrow(
      'ambiguous restore failure',
    );
    await expect(restoreFamilyQuestBackup(options, backup)).resolves.toEqual({
      schemaVersion: 1,
      restoredSheets: Object.keys(backup.tables),
    });
    const restoredTables = await readFamilyQuestSheetTables(
      options.transport,
      spreadsheetId,
      ['Members'],
    );
    expect(restoredTables.Members).toEqual(backup.tables.Members);
  });

  it('rejects invalid backups and uninitialized or unsupported destinations', async () => {
    const options = await createSeededOptions();
    const backup = await exportFamilyQuestBackup(options);

    await expect(
      restoreFamilyQuestBackup(
        { transport: options.transport, spreadsheetId },
        backup,
      ),
    ).rejects.toThrow(/single-writer serializer/);

    await expect(
      restoreFamilyQuestBackup(options, { ...backup, schemaVersion: 2 }),
    ).rejects.toThrow(/Unsupported Family Quest backup schema version/);

    await expect(
      restoreFamilyQuestBackup(options, {
        ...backup,
        checksumSha256: '0'.repeat(64),
      }),
    ).rejects.toThrow(/checksum/);

    for (const brokenTables of [
      null,
      {},
      { ...backup.tables, Members: 'not-array' },
      { ...backup.tables, Members: [] },
      {
        ...backup.tables,
        Members: [['wrong', 'headers']],
      },
      {
        ...backup.tables,
        Members: [
          [...FAMILY_QUEST_SHEET_HEADERS.Members],
          new Array<string>(FAMILY_QUEST_SHEET_HEADERS.Members.length + 1).fill(
            'x',
          ),
        ],
      },
    ]) {
      await expect(
        restoreFamilyQuestBackup(options, {
          ...backup,
          tables: brokenTables as typeof backup.tables,
        }),
      ).rejects.toThrow(DomainValidationError);
    }

    const blankTransport = new FakeGoogleSheetsTransport('blank-backup-sheet');
    await expect(
      restoreFamilyQuestBackup(
        {
          transport: blankTransport,
          spreadsheetId: 'blank-backup-sheet',
          serializer: createInMemoryWriteSerializer(),
        },
        backup,
      ),
    ).rejects.toThrow(/must be initialized/);

    await initializeFamilyQuestSchema({
      transport: blankTransport,
      spreadsheetId: 'blank-backup-sheet',
      serializer: createInMemoryWriteSerializer(),
    });
    blankTransport.deleteSheet('Assets');
    await expect(
      restoreFamilyQuestBackup(
        {
          transport: blankTransport,
          spreadsheetId: 'blank-backup-sheet',
          serializer: createInMemoryWriteSerializer(),
        },
        backup,
      ),
    ).rejects.toThrow(/must be initialized/);
  });
});
