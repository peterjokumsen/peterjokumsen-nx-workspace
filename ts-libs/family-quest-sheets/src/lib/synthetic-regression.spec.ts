import {
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_PREVIEW_ACTOR,
  SyntheticFamilyQuestRepository,
  createDeterministicClock,
  parseIsoDate,
  parseIsoDateTime,
  parseMemberId,
  parseQuestId,
  type IsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import { FakeGoogleDriveTransport } from './google-drive-transport';
import {
  migrateFamilyQuestToV2,
  planFamilyQuestMigration,
  rollbackFamilyQuestMigration,
} from './migration';
import {
  encodeAbilityRowV2,
  encodeCampaignRowV2,
  encodeCharacterRowV2,
  encodeGuideBlockRowV2,
  encodeInventoryRowV2,
  encodeLocationRowV2,
  encodePromptRowV2,
  encodeVillainRowV2,
  parseV2Id,
} from './rows';
import {
  FamilyQuestRuntimeConfigurationError,
  createFamilyQuestRuntimeVerifier,
  verifyFamilyQuestRuntime,
} from './runtime-verification';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  initializeFamilyQuestSchema,
} from './schema';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  loadCanonicalFamilyQuestSchemaContract,
} from './schema-contract';
import {
  detectFamilyQuestSchemaLayout,
  validateFamilyQuestV2Schema,
} from './schema-v2-validation';
import { createInMemoryWriteSerializer } from './serializer';
import { FakeGoogleSheetsTransport } from './transport';
import { createVerifiedFamilyQuestRepository } from './verified-repository';

const spreadsheetId = 'synthetic-regression-sheet';
const schemaAssetFileId = 'synthetic-regression-schema-file';
const schemaAssetFolderId = 'synthetic-regression-schema-folder';
const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const D0 = parseIsoDate('2026-02-01');

function createStagingDrive(): FakeGoogleDriveTransport {
  const drive = new FakeGoogleDriveTransport('staging');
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

function runtimeConfig() {
  return {
    environment: 'staging' as const,
    spreadsheetId,
    schemaAssetFileId,
    schemaAssetFolderId,
  };
}

function legacyTables(): Record<string, string[][]> {
  const contract = loadCanonicalFamilyQuestSchemaContract().contract;
  const tables: Record<string, string[][]> = {};
  for (const [name, headers] of Object.entries(contract.baseline.sheets)) {
    tables[name] = [[...headers]];
  }
  const character = {
    ...SYNTHETIC_CHARACTERS[0],
    characterClass: 'Lantern Keeper',
    summary: 'Synthetic summary',
    signatureAbility: 'Beacon',
    equipment: 'Lamp',
    comicWeakness: 'Naps',
    visualContinuity: 'Green cloak',
    personalQuest: 'Find the orchard',
    canonStatus: 'canon',
    revision: 1,
    updatedAt: T0,
    sourceBlockId: 'block-character',
  };
  tables['Characters']?.push(encodeCharacterRowV2(character).slice(0, 14));
  tables['Abilities']?.push(
    encodeAbilityRowV2({
      id: parseV2Id('ability-beacon', 'ability', 'id'),
      characterId: character.id,
      name: 'Beacon',
      description: 'Lights the way',
      isUltimate: false,
      isSignature: true,
      sortOrder: 0,
      revision: 1,
    }),
  );
  tables['Inventory']?.push(
    encodeInventoryRowV2({
      id: parseV2Id('item-lantern', 'item', 'id'),
      name: 'Lantern',
      rarity: 'common',
      effect: 'Glows',
      characterId: character.id,
      revision: 1,
      sourceBlockId: 'block-item',
    }),
  );
  tables['Locations']?.push(
    encodeLocationRowV2({
      id: parseV2Id('location-library', 'location', 'id'),
      name: 'Library',
      description: 'Quiet room',
      status: 'visited',
      revision: 1,
      sourceBlockId: 'block-location',
    }),
  );
  tables['Villains']?.push(
    encodeVillainRowV2({
      id: parseV2Id('villain-fog', 'villain', 'id'),
      name: 'The Fog',
      description: 'Loses keys',
      revision: 1,
      sourceBlockId: 'block-villain',
    }),
  );
  tables['Prompts']?.push(
    encodePromptRowV2({
      id: parseV2Id('prompt-portrait', 'prompt', 'id'),
      name: 'Portrait',
      style: 'cartoon',
      prompt: 'Draw a friendly lamp',
      sourceBlockId: 'block-prompt',
    }),
  );
  tables['Campaign']?.push(
    encodeCampaignRowV2({
      id: parseV2Id('campaign-ember', 'campaign', 'id'),
      title: 'Ember Hollow',
      content: 'Chapter one',
      revision: 1,
      sourceBlockId: 'block-campaign',
    }),
  );
  tables['GuideBlocks']?.push(
    encodeGuideBlockRowV2({
      blockId: 'guide-block-1',
      sortOrder: 0,
      markdown: '# Guide',
      sourcePage: 'page-1',
      sourceSequence: 1,
    }),
  );
  return tables;
}

describe('Family Quest offline Phase 2 regression', () => {
  it('migrates legacy-live content losslessly, verifies runtime schema and rolls back', async () => {
    const transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'Legacy Sheet',
      'staging',
    );
    for (const [name, rows] of Object.entries(legacyTables())) {
      transport.setSheetValues(name, rows);
    }
    const serializer = createInMemoryWriteSerializer();
    const clock = { now: () => T0 };
    const options = { transport, spreadsheetId, serializer, clock };
    expect(
      (await detectFamilyQuestSchemaLayout(transport, spreadsheetId)).layout,
    ).toBe('legacy-live-17-tab');
    const plan = await planFamilyQuestMigration(options);
    expect(plan.unresolved).toEqual([]);
    expect(plan.sourceSchemaVersion).toBeNull();
    const result = await migrateFamilyQuestToV2(options);
    expect(result.migrated).toBe(true);
    expect(result.fromLayout).toBe('legacy-live-17-tab');
    expect(result.readbackChecksumSha256).toBe(plan.checksumSha256);
    expect(
      (await detectFamilyQuestSchemaLayout(transport, spreadsheetId)).layout,
    ).toBe('target-v2');
    const validated = await validateFamilyQuestV2Schema(
      transport,
      spreadsheetId,
    );
    expect(validated.tables.Characters).toHaveLength(1);
    expect(validated.tables.Abilities).toHaveLength(1);
    expect(validated.tables.Inventory).toHaveLength(1);
    expect(validated.tables.Meta).toContainEqual({
      key: 'initializedAt',
      value: T0,
    });
    await expect(
      verifyFamilyQuestRuntime({
        config: runtimeConfig(),
        sheetsTransport: transport,
        driveTransport: createStagingDrive(),
        clock,
      }),
    ).resolves.toMatchObject({
      environment: 'staging',
      schemaVersion: 2,
      layoutName: 'family-quest',
    });

    await rollbackFamilyQuestMigration(options, result.backup!);
    const rolledBack = await detectFamilyQuestSchemaLayout(
      transport,
      spreadsheetId,
    );
    expect(rolledBack.layout).toBe('legacy-live-17-tab');
    const charactersHeader = transport
      .readSheet('Characters')
      .slice(0, 1)
      .map((row) => row.slice(0, 14));
    expect(charactersHeader).toEqual([
      [
        ...loadCanonicalFamilyQuestSchemaContract().contract.baseline.sheets[
          'Characters'
        ]!,
      ],
    ]);
  });

  it('chains v1 migration, runtime verification, verified repository reads and drift fail-closed behavior', async () => {
    const transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'V1 Sheet',
      'staging',
    );
    const serializer = createInMemoryWriteSerializer();
    const initializationClock = createDeterministicClock(T0);
    await initializeFamilyQuestSchema({
      transport,
      spreadsheetId,
      serializer,
      clock: initializationClock,
    });
    expect(
      (await detectFamilyQuestSchemaLayout(transport, spreadsheetId)).layout,
    ).toBe('repository-v1');

    const drive = createStagingDrive();
    const verifier = createFamilyQuestRuntimeVerifier({
      config: { ...runtimeConfig(), schemaCacheTtlMs: 60_000 },
      sheetsTransport: transport,
      driveTransport: drive,
      clock: { now: () => T0 },
    });
    await expect(verifier.verify()).rejects.toThrow(
      FamilyQuestRuntimeConfigurationError,
    );

    const clockwise = { now: () => T0 };
    const migration = await migrateFamilyQuestToV2({
      transport,
      spreadsheetId,
      serializer,
      clock: clockwise,
    });
    expect(migration.migrated).toBe(true);
    expect(
      (await detectFamilyQuestSchemaLayout(transport, spreadsheetId)).layout,
    ).toBe('target-v2');
    await expect(verifier.verify()).resolves.toMatchObject({
      schemaVersion: 2,
      schemaDigest: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
    });
    const second = await migrateFamilyQuestToV2({
      transport,
      spreadsheetId,
      serializer,
      clock: clockwise,
    });
    expect(second.migrated).toBe(false);

    const syntheticRepository = new SyntheticFamilyQuestRepository();
    const listSpy = jest.spyOn(syntheticRepository, 'listQuests');
    const verifiedRepository = createVerifiedFamilyQuestRepository(
      syntheticRepository,
      verifier,
    );
    await expect(
      verifiedRepository.listQuests(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toHaveLength(3);
    expect(listSpy).toHaveBeenCalledTimes(1);

    const abilitiesHeader = [
      ...loadCanonicalFamilyQuestSchemaContract().contract.target.sheets[
        'Abilities'
      ]!.columns.map((column) => column.name),
    ];
    [abilitiesHeader[0], abilitiesHeader[1]] = [
      abilitiesHeader[1] as string,
      abilitiesHeader[0] as string,
    ];
    transport.setSheetValues('Abilities', [abilitiesHeader]);
    verifier.invalidate();
    await expect(
      verifiedRepository.listQuests(SYNTHETIC_PREVIEW_ACTOR),
    ).rejects.toThrow(FamilyQuestRuntimeConfigurationError);
    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  it('preserves existing v1 backup metadata and schema headers during Phase 2 changes', () => {
    expect(FAMILY_QUEST_SHEET_HEADERS.Members).toEqual([
      'id',
      'displayName',
      'role',
      'status',
      'createdAt',
      'identityProvider',
      'identitySubject',
    ]);
    const quest = SYNTHETIC_FAMILY_QUESTS[0];
    expect(quest.id).toBe(parseQuestId('quest-lantern-hollow'));
    expect(parseMemberId(quest.createdByMemberId)).toBe(
      parseMemberId('member-robin'),
    );
    const timestamp: IsoDateTime = parseIsoDateTime('2026-01-10T00:00:00.000Z');
    expect(timestamp).toBe(T0);
    expect(parseIsoDate('2026-02-01')).toBe(D0);
  });
});
