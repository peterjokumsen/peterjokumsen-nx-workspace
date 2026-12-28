import {
  AuthorizationError,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_MEMBER_ACTOR,
  SYNTHETIC_PREVIEW_ACTOR,
  SYNTHETIC_QUEST_REVISIONS,
  createDeterministicClock,
  parseIdempotencyKey,
  parseInvitationId,
  parseIsoDate,
  parseIsoDateTime,
  parseMemberId,
  parseQuestId,
  type AuthenticatedActor,
} from '@peterjokumsen/family-quest/domain';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeGoogleDriveTransport } from './google-drive-transport';
import {
  migrateFamilyQuestToV2,
  planFamilyQuestMigration,
  rollbackFamilyQuestMigration,
  type FamilyQuestMigrationBackup,
} from './migration';
import {
  FileFamilyQuestMigrationBackupStore,
  FileFamilyQuestMigrationStateStore,
} from './migration-storage';
import {
  encodeAbilityRowV2,
  encodeAdventureRowV2,
  encodeAssetRowV2,
  encodeCampaignRowV2,
  encodeCharacterRow,
  encodeCharacterRowV2,
  encodeGuideBlockRowV2,
  encodeInventoryRowV2,
  encodeInvitationRow,
  encodeLocationRowV2,
  encodeMemberRow,
  encodePromptRowV2,
  encodeQuestRevisionRow,
  encodeQuestRow,
  encodeVillainRowV2,
  parseV2Id,
  type AssetRecordV2,
} from './rows';
import {
  FamilyQuestRuntimeConfigurationError,
  createFamilyQuestRuntimeVerifier,
} from './runtime-verification';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_NAMES,
  initializeFamilyQuestSchema,
  type FamilyQuestV2SheetName,
} from './schema';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  loadCanonicalFamilyQuestSchemaContract,
} from './schema-contract';
import {
  detectFamilyQuestSchemaLayout,
  validateFamilyQuestV2Schema,
} from './schema-v2-validation';
import { seedFamilyQuestSheets } from './seed';
import { createInMemoryWriteSerializer } from './serializer';
import { SheetsFamilyQuestRepository } from './sheets-repository';
import {
  SheetsFamilyQuestRepositoryV2,
  type SheetsFamilyQuestRepositoryV2Options,
} from './sheets-repository-v2';
import { FakeGoogleSheetsTransport, type SheetCellValue } from './transport';
import { createVerifiedFamilyQuestRepositoryV2 } from './verified-repository-v2';

const spreadsheetId = 'synthetic-regression-sheet';
const productionSpreadsheetId = 'synthetic-regression-production';
const schemaAssetFileId = 'synthetic-regression-schema-file';
const schemaAssetFolderId = 'synthetic-regression-schema-folder';
const productionSchemaAssetFileId = 'synthetic-prod-schema-file';
const productionSchemaAssetFolderId = 'synthetic-prod-schema-folder';
const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const T1 = parseIsoDateTime('2026-01-11T00:00:00.000Z');
const D0 = parseIsoDate('2026-02-01');
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function createStores() {
  const directory = await mkdtemp(join(tmpdir(), 'fq-regression-'));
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

function createDrive(
  environment: 'staging' | 'production' = 'staging',
): FakeGoogleDriveTransport {
  const drive = new FakeGoogleDriveTransport(environment);
  drive.setFile(
    {
      id:
        environment === 'staging'
          ? schemaAssetFileId
          : productionSchemaAssetFileId,
      name: 'schema.json',
      mimeType: 'application/json',
      parents: [
        environment === 'staging'
          ? schemaAssetFolderId
          : productionSchemaAssetFolderId,
      ],
    },
    loadCanonicalFamilyQuestSchemaContract().raw,
  );
  return drive;
}

function runtimeConfig(environment: 'staging' | 'production' = 'staging') {
  return {
    environment,
    spreadsheetId:
      environment === 'staging' ? spreadsheetId : productionSpreadsheetId,
    schemaAssetFileId:
      environment === 'staging'
        ? schemaAssetFileId
        : productionSchemaAssetFileId,
    schemaAssetFolderId:
      environment === 'staging'
        ? schemaAssetFolderId
        : productionSchemaAssetFolderId,
  };
}

function v1SourceTables(): Record<string, string[][]> {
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
    Requests: [[...FAMILY_QUEST_SHEET_HEADERS.Requests]],
  };
}

function projectRow(
  sourceHeaders: readonly string[],
  row: readonly SheetCellValue[],
  targetHeaders: readonly string[],
): SheetCellValue[] {
  const indexes = new Map(
    sourceHeaders.map((header, index) => [header, index]),
  );
  return targetHeaders.map((header) => {
    const index = indexes.get(header);
    return index === undefined ? '' : (row[index] ?? '');
  });
}

function legacyRichTables(): Record<string, SheetCellValue[][]> {
  const contract = loadCanonicalFamilyQuestSchemaContract().contract;
  const tables: Record<string, SheetCellValue[][]> = {};
  for (const [name, headers] of Object.entries(contract.baseline.sheets)) {
    tables[name] = [[...headers]];
  }
  const pushTargetRow = (
    tab: string,
    targetHeaders: readonly string[],
    row: readonly SheetCellValue[],
  ) => {
    tables[tab]?.push(
      projectRow(
        targetHeaders,
        row,
        contract.baseline.sheets[tab] as readonly string[],
      ),
    );
  };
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
  pushTargetRow(
    'Characters',
    FAMILY_QUEST_V2_SHEET_HEADERS.Characters,
    encodeCharacterRowV2(character),
  );
  pushTargetRow(
    'Abilities',
    FAMILY_QUEST_V2_SHEET_HEADERS.Abilities,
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
  const locationId = parseV2Id('location-library', 'location', 'id');
  pushTargetRow(
    'Locations',
    FAMILY_QUEST_V2_SHEET_HEADERS.Locations,
    encodeLocationRowV2({
      id: locationId,
      name: 'Library',
      description: 'Quiet room',
      status: 'visited',
      revision: 1,
      sourceBlockId: 'block-location',
    }),
  );
  pushTargetRow(
    'Adventures',
    FAMILY_QUEST_V2_SHEET_HEADERS.Adventures,
    encodeAdventureRowV2({
      id: parseV2Id('adventure-library', 'adventure', 'id'),
      episode: 1,
      title: 'Library lantern',
      locationId,
      occurredDate: D0,
      description: 'Adventure',
      newCanon: 'Lanterns are friendly',
      xp: 10,
      status: 'published',
      revision: 1,
      updatedAt: T0,
      sourceBlockId: 'block-adventure',
    }),
  );
  pushTargetRow(
    'Inventory',
    FAMILY_QUEST_V2_SHEET_HEADERS.Inventory,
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
  pushTargetRow(
    'Villains',
    FAMILY_QUEST_V2_SHEET_HEADERS.Villains,
    encodeVillainRowV2({
      id: parseV2Id('villain-fog', 'villain', 'id'),
      name: 'The Fog',
      description: 'Loses keys',
      revision: 1,
      sourceBlockId: 'block-villain',
    }),
  );
  pushTargetRow(
    'Prompts',
    FAMILY_QUEST_V2_SHEET_HEADERS.Prompts,
    encodePromptRowV2({
      id: parseV2Id('prompt-portrait', 'prompt', 'id'),
      name: 'Portrait',
      style: 'cartoon',
      prompt: 'Draw a friendly lamp',
      sourceBlockId: 'block-prompt',
    }),
  );
  pushTargetRow(
    'Campaign',
    FAMILY_QUEST_V2_SHEET_HEADERS.Campaign,
    encodeCampaignRowV2({
      id: parseV2Id('campaign-ember', 'campaign', 'id'),
      title: 'Ember Hollow',
      content: 'Chapter one',
      revision: 1,
      sourceBlockId: 'block-campaign',
    }),
  );
  pushTargetRow(
    'GuideBlocks',
    FAMILY_QUEST_V2_SHEET_HEADERS.GuideBlocks,
    encodeGuideBlockRowV2({
      blockId: 'guide-block-1',
      sortOrder: 0,
      markdown: '# Guide',
      sourcePage: 'page-1',
      sourceSequence: 1,
    }),
  );
  const placeholder: AssetRecordV2 = {
    id: 'asset-legacy-placeholder',
    purpose: 'avatar',
    style: 'pixel',
    theme: 'any',
    version: 1,
    sortOrder: 0,
    enabled: false,
  };
  pushTargetRow(
    'Assets',
    FAMILY_QUEST_V2_SHEET_HEADERS.Assets,
    encodeAssetRowV2(placeholder),
  );
  return tables;
}

function migrationOptions(
  transport: FakeGoogleSheetsTransport,
  stores: {
    readonly backupStore: FileFamilyQuestMigrationBackupStore;
    readonly stateStore: FileFamilyQuestMigrationStateStore;
  },
  overrides: Record<string, unknown> = {},
) {
  return {
    transport,
    spreadsheetId,
    environment: 'staging' as const,
    backupStore: stores.backupStore,
    stateStore: stores.stateStore,
    serializer: createInMemoryWriteSerializer(),
    clock: { now: () => T0 },
    ...overrides,
  };
}

function trimTableRows(
  rows: readonly (readonly SheetCellValue[])[],
): SheetCellValue[][] {
  const trimmed = rows.map((row) => {
    let end = row.length;
    while (end > 0 && row[end - 1] === '') {
      end -= 1;
    }
    return [...row.slice(0, end)];
  });
  while (
    trimmed.length > 0 &&
    (trimmed[trimmed.length - 1] as SheetCellValue[]).length === 0
  ) {
    trimmed.pop();
  }
  return trimmed;
}

async function readTrimmedTable(
  transport: FakeGoogleSheetsTransport,
  name: string,
): Promise<SheetCellValue[][]> {
  const [range] = await transport.batchGetValues(spreadsheetId, [name]);
  return trimTableRows(range?.values ?? []);
}

function captureV2Tables(
  transport: FakeGoogleSheetsTransport,
): Record<FamilyQuestV2SheetName, SheetCellValue[][]> {
  const result = {} as Record<FamilyQuestV2SheetName, SheetCellValue[][]>;
  for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
    result[name] = transport.readSheet(name);
  }
  return result;
}

describe('Family Quest offline Phase 2 regression', () => {
  it('migrates legacy-live content, preserves all 19 tabs and restores the exact layout across rollback and remigration', async () => {
    const legacy = legacyRichTables();
    const transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'Legacy Sheet',
      'staging',
    );
    for (const [name, rows] of Object.entries(legacy)) {
      transport.setSheetValues(name, rows);
    }
    const stores = await createStores();
    const options = migrationOptions(transport, stores);
    expect(
      (await detectFamilyQuestSchemaLayout(transport, spreadsheetId)).layout,
    ).toBe('legacy-live-17-tab');
    const plan = await planFamilyQuestMigration({
      transport,
      spreadsheetId,
      clock: { now: () => T0 },
    });
    expect(plan.unresolved).toEqual([]);
    expect(plan.sourceSchemaVersion).toBeNull();
    const result = await migrateFamilyQuestToV2(options);
    expect(result.migrated).toBe(true);
    expect(result.fromLayout).toBe('legacy-live-17-tab');
    expect(result.readbackChecksumSha256).toBe(plan.checksumSha256);
    expect(result.backup).toMatchObject({
      environment: 'staging',
      spreadsheetId,
      sourceLayout: 'legacy-live-17-tab',
    });
    expect(
      (await detectFamilyQuestSchemaLayout(transport, spreadsheetId)).layout,
    ).toBe('target-v2');
    const validated = await validateFamilyQuestV2Schema(
      transport,
      spreadsheetId,
    );
    expect(validated.tables.Characters).toHaveLength(1);
    expect(validated.tables.Abilities).toHaveLength(1);
    expect(validated.tables.Adventures).toHaveLength(1);
    expect(validated.tables.Inventory).toHaveLength(1);
    expect(validated.tables.Locations).toHaveLength(1);
    expect(validated.tables.Villains).toHaveLength(1);
    expect(validated.tables.Prompts).toHaveLength(1);
    expect(validated.tables.Campaign).toHaveLength(1);
    expect(validated.tables.GuideBlocks).toHaveLength(1);
    expect(validated.tables.Assets).toHaveLength(1);
    expect(validated.tables.Meta).toContainEqual({
      key: 'initializedAt',
      value: T0,
    });
    const migratedSnapshot = captureV2Tables(transport);
    expect(Object.keys(migratedSnapshot).sort()).toEqual(
      [...FAMILY_QUEST_V2_SHEET_NAMES].sort(),
    );
    for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
      expect(migratedSnapshot[name][0]).toEqual([
        ...FAMILY_QUEST_V2_SHEET_HEADERS[name],
      ]);
    }
    await expect(
      createFamilyQuestRuntimeVerifier({
        config: runtimeConfig(),
        sheetsTransport: transport,
        driveTransport: createDrive(),
        clock: { now: () => T0 },
      }).verify(),
    ).resolves.toMatchObject({
      environment: 'staging',
      schemaVersion: 2,
      layoutName: 'family-quest',
    });

    const durableBackup = await stores.backupStore.load(
      result.backup?.backupId as string,
    );
    expect(durableBackup?.checksumSha256).toBe(result.backup?.checksumSha256);
    await rollbackFamilyQuestMigration(
      options,
      durableBackup as FamilyQuestMigrationBackup,
    );
    const rolledBack = await detectFamilyQuestSchemaLayout(
      transport,
      spreadsheetId,
    );
    expect(rolledBack.layout).toBe('legacy-live-17-tab');
    for (const [name, rows] of Object.entries(legacy)) {
      await expect(readTrimmedTable(transport, name)).resolves.toEqual(
        trimTableRows(rows),
      );
    }
    expect(
      (await transport.getSpreadsheet(spreadsheetId)).sheets.map(
        (sheet) => sheet.properties.title,
      ),
    ).toEqual(Object.keys(legacy));

    const remigrated = await migrateFamilyQuestToV2(
      migrationOptions(transport, stores.fresh()),
    );
    expect(remigrated.migrated).toBe(true);
    expect(captureV2Tables(transport)).toEqual(migratedSnapshot);
  });

  it('runs verified v2 repository reads and writes on the migrated spreadsheet and recovers mutations across fresh instances', async () => {
    const transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'V1 Sheet',
      'staging',
    );
    for (const [name, rows] of Object.entries(v1SourceTables())) {
      transport.setSheetValues(name, rows);
    }
    expect(
      (await detectFamilyQuestSchemaLayout(transport, spreadsheetId)).layout,
    ).toBe('repository-v1');
    const stores = await createStores();
    const migration = await migrateFamilyQuestToV2(
      migrationOptions(transport, stores),
    );
    expect(migration.migrated).toBe(true);
    expect(migration.fromLayout).toBe('repository-v1');
    const untouchedBefore = captureV2Tables(transport);

    const verifier = createFamilyQuestRuntimeVerifier({
      config: runtimeConfig(),
      sheetsTransport: transport,
      driveTransport: createDrive(),
      clock: { now: () => T0 },
    });
    const repoOptions: SheetsFamilyQuestRepositoryV2Options = {
      transport,
      spreadsheetId,
      environment: 'staging',
      activation: 'enabled',
      serializer: createInMemoryWriteSerializer(),
      clock: { now: () => T0 },
    };
    const repository = createVerifiedFamilyQuestRepositoryV2(
      repoOptions,
      verifier,
    );
    const quests = await repository.listQuests(SYNTHETIC_PREVIEW_ACTOR);
    expect(quests).toHaveLength(3);
    await expect(
      repository.listMembers(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toHaveLength(4);
    await expect(
      repository.listCharacters(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toHaveLength(3);
    await expect(
      repository.listInvitations(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toHaveLength(1);
    await expect(
      repository.listQuestRevisions(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-picnic-meadow'),
      ),
    ).resolves.toHaveLength(1);

    const started = await repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
      questId: parseQuestId('quest-lantern-hollow'),
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('regression-start'),
      transition: { type: 'start' },
    });
    expect(started.quest).toMatchObject({
      id: 'quest-lantern-hollow',
      status: 'in-progress',
      revision: 2,
    });
    expect(
      transport
        .readSheet('Quests')
        .find((row) => row[0] === 'quest-lantern-hollow')?.[5],
    ).toBe('in-progress');
    const createdInvitation = await repository.createInvitation(
      SYNTHETIC_PREVIEW_ACTOR,
      {
        idempotencyKey: parseIdempotencyKey('regression-invite'),
        recipientLabel: 'Regression Recipient',
        recipientIdentityProvider: 'github',
        recipientIdentitySubject: 'synthetic-regression-recipient',
        role: 'member',
        tokenHash: 'e'.repeat(64),
        expiresAt: parseIsoDateTime('2030-01-01T00:00:00.000Z'),
      },
    );
    expect(createdInvitation.status).toBe('pending');
    const untouchedAfter = captureV2Tables(transport);
    expect(untouchedAfter.Characters).toEqual(untouchedBefore.Characters);
    expect(untouchedAfter.Abilities).toEqual(untouchedBefore.Abilities);
    expect(untouchedAfter.Inventory).toEqual(untouchedBefore.Inventory);
    expect(untouchedAfter.Campaign).toEqual(untouchedBefore.Campaign);
    expect(untouchedAfter.GuideBlocks).toEqual(untouchedBefore.GuideBlocks);
    expect(untouchedAfter.Requests).toEqual(untouchedBefore.Requests);
    expect(untouchedAfter.Assets).toEqual(untouchedBefore.Assets);
    expect(untouchedAfter.Meta).toEqual(untouchedBefore.Meta);

    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    const recoveryInput = {
      questId: parseQuestId('quest-picnic-meadow'),
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('regression-recover-complete'),
      transition: { type: 'complete' as const, note: 'Recovered' },
    };
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, recoveryInput),
    ).rejects.toThrow();
    const freshVerifier = createFamilyQuestRuntimeVerifier({
      config: runtimeConfig(),
      sheetsTransport: transport,
      driveTransport: createDrive(),
      clock: { now: () => T1 },
    });
    const freshRepository = createVerifiedFamilyQuestRepositoryV2(
      {
        ...repoOptions,
        serializer: createInMemoryWriteSerializer(),
        clock: { now: () => T1 },
      },
      freshVerifier,
    );
    const recovered = await freshRepository.transitionQuest(
      SYNTHETIC_MEMBER_ACTOR,
      recoveryInput,
    );
    expect(recovered.quest).toMatchObject({
      id: 'quest-picnic-meadow',
      status: 'completed',
      revision: 2,
    });
    await expect(
      freshRepository.listProgressEvents(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-picnic-meadow'),
      ),
    ).resolves.toHaveLength(1);
    const finalFreshRepository = createVerifiedFamilyQuestRepositoryV2(
      {
        ...repoOptions,
        serializer: createInMemoryWriteSerializer(),
        clock: { now: () => T1 },
      },
      createFamilyQuestRuntimeVerifier({
        config: runtimeConfig(),
        sheetsTransport: transport,
        driveTransport: createDrive(),
        clock: { now: () => T1 },
      }),
    );
    await expect(
      finalFreshRepository.listQuestRevisions(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-picnic-meadow'),
      ),
    ).resolves.toHaveLength(2);
  });

  it('enforces authorization and environment isolation, rejects stale grants and detects schema drift', async () => {
    const transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'V1 Sheet',
      'staging',
    );
    for (const [name, rows] of Object.entries(v1SourceTables())) {
      transport.setSheetValues(name, rows);
    }
    const stores = await createStores();
    await migrateFamilyQuestToV2(migrationOptions(transport, stores));
    const drive = createDrive();
    const verifier = createFamilyQuestRuntimeVerifier({
      config: { ...runtimeConfig(), schemaCacheTtlMs: 60_000 },
      sheetsTransport: transport,
      driveTransport: drive,
      clock: { now: () => T0 },
    });
    const repoOptions: SheetsFamilyQuestRepositoryV2Options = {
      transport,
      spreadsheetId,
      environment: 'staging',
      activation: 'enabled',
      serializer: createInMemoryWriteSerializer(),
      clock: { now: () => T0 },
    };
    const repository = createVerifiedFamilyQuestRepositoryV2(
      repoOptions,
      verifier,
    );
    await expect(
      repository.listQuests(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toHaveLength(3);
    const nonAdmin: AuthenticatedActor = {
      memberId: parseMemberId('member-rowan'),
    };
    await expect(repository.listInvitations(nonAdmin)).rejects.toThrow(
      AuthorizationError,
    );
    await expect(
      repository.transitionQuest(
        { memberId: parseMemberId('member-casey') },
        {
          questId: parseQuestId('quest-lantern-hollow'),
          expectedRevision: 1,
          idempotencyKey: parseIdempotencyKey('regression-revoked'),
          transition: { type: 'start' },
        },
      ),
    ).rejects.toThrow(AuthorizationError);

    const members = transport.readSheet('Members');
    const rowanIndex = members.findIndex((row) => row[0] === 'member-rowan');
    const statusIndex = FAMILY_QUEST_V2_SHEET_HEADERS.Members.indexOf('status');
    (members[rowanIndex] as SheetCellValue[])[statusIndex] = 'revoked';
    transport.setSheetValues('Members', members);
    await expect(repository.listQuests(SYNTHETIC_MEMBER_ACTOR)).rejects.toThrow(
      AuthorizationError,
    );

    const productionTransport = new FakeGoogleSheetsTransport(
      productionSpreadsheetId,
      'Production Sheet',
      'production',
    );
    for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
      productionTransport.setSheetValues(name, transport.readSheet(name));
    }
    const productionVerifier = createFamilyQuestRuntimeVerifier({
      config: runtimeConfig('production'),
      sheetsTransport: productionTransport,
      driveTransport: createDrive('production'),
      clock: { now: () => T0 },
    });
    await expect(productionVerifier.verify()).resolves.toMatchObject({
      environment: 'production',
      spreadsheetId: productionSpreadsheetId,
    });
    const productionRepository = createVerifiedFamilyQuestRepositoryV2(
      {
        transport: productionTransport,
        spreadsheetId: productionSpreadsheetId,
        environment: 'production',
        activation: 'enabled',
        serializer: createInMemoryWriteSerializer(),
        clock: { now: () => T0 },
      },
      productionVerifier,
    );
    await expect(
      productionRepository.listQuests(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toHaveLength(3);
    await expect(
      createFamilyQuestRuntimeVerifier({
        config: runtimeConfig(),
        sheetsTransport: productionTransport,
        driveTransport: createDrive(),
      }).verify(),
    ).rejects.toThrow(FamilyQuestRuntimeConfigurationError);
    await expect(
      createFamilyQuestRuntimeVerifier({
        config: runtimeConfig('production'),
        sheetsTransport: transport,
        driveTransport: createDrive('production'),
      }).verify(),
    ).rejects.toThrow(FamilyQuestRuntimeConfigurationError);
    expect(() =>
      createVerifiedFamilyQuestRepositoryV2(repoOptions, productionVerifier),
    ).toThrow(FamilyQuestRuntimeConfigurationError);
    expect(
      () =>
        new SheetsFamilyQuestRepositoryV2({
          transport: productionTransport,
          spreadsheetId: productionSpreadsheetId,
          environment: 'staging',
          activation: 'enabled',
        }),
    ).toThrow();

    // Restore the revoked member and verify schema drift fails closed.
    const restoredMembers = transport.readSheet('Members');
    const restoredRowanIndex = restoredMembers.findIndex(
      (row) => row[0] === 'member-rowan',
    );
    (restoredMembers[restoredRowanIndex] as SheetCellValue[])[statusIndex] =
      'active';
    transport.setSheetValues('Members', restoredMembers);
    const driftedHeader = [
      ...FAMILY_QUEST_V2_SHEET_HEADERS.Abilities,
    ] as SheetCellValue[];
    driftedHeader[0] = 'wrong';
    transport.setSheetValues('Abilities', [driftedHeader]);
    verifier.invalidate();
    await expect(
      repository.listQuests(SYNTHETIC_PREVIEW_ACTOR),
    ).rejects.toThrow(FamilyQuestRuntimeConfigurationError);
  });

  it('keeps v1 compatibility and disables v2 activation by default', async () => {
    expect(FAMILY_QUEST_SHEET_HEADERS.Members).toEqual([
      'id',
      'displayName',
      'role',
      'status',
      'createdAt',
      'identityProvider',
      'identitySubject',
    ]);
    expect(FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST).toHaveLength(64);
    expect(SYNTHETIC_FAMILY_QUESTS[0]?.id).toBe(
      parseQuestId('quest-lantern-hollow'),
    );
    expect(parseIsoDateTime('2026-01-10T00:00:00.000Z')).toBe(T0);
    expect(D0).toBe(parseIsoDate('2026-02-01'));
    const v1Transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'V1 Compatibility Sheet',
      'staging',
    );
    const serializer = createInMemoryWriteSerializer();
    const v1Clock = createDeterministicClock(T0);
    await initializeFamilyQuestSchema({
      transport: v1Transport,
      spreadsheetId,
      serializer,
      clock: v1Clock,
    });
    await seedFamilyQuestSheets({
      transport: v1Transport,
      spreadsheetId,
      serializer,
      clock: v1Clock,
    });
    const v1Repository = new SheetsFamilyQuestRepository({
      transport: v1Transport,
      spreadsheetId,
      serializer,
      clock: v1Clock,
    });
    await expect(
      v1Repository.listQuests(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toEqual(SYNTHETIC_FAMILY_QUESTS);
    expect(
      () =>
        new SheetsFamilyQuestRepositoryV2({
          transport: v1Transport,
          spreadsheetId,
          environment: 'staging',
        }),
    ).toThrow(AuthorizationError);
    const v2OnV1 = new SheetsFamilyQuestRepositoryV2({
      transport: v1Transport,
      spreadsheetId,
      environment: 'staging',
      activation: 'enabled',
      serializer: createInMemoryWriteSerializer(),
    });
    await expect(v2OnV1.listQuests(SYNTHETIC_PREVIEW_ACTOR)).rejects.toThrow();
    expect(v1Transport.readSheet('Members')[0]).toEqual([
      ...FAMILY_QUEST_SHEET_HEADERS.Members,
    ]);
    expect(parseInvitationId('invitation-synthetic-1')).toBe(
      'invitation-synthetic-1',
    );
  });
});
