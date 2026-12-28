import {
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_QUEST_REVISIONS,
  applyQuestTransitionMutation,
  parseIsoDate,
  parseIsoDateTime,
  parseMemberId,
  parseProgressEventId,
  type EditorialRequest,
} from '@peterjokumsen/family-quest/domain';
import {
  encodeAbilityRowV2,
  encodeAdventureRowV2,
  encodeAssetRowV2,
  encodeCampaignRowV2,
  encodeCharacterRowV2,
  encodeGuideBlockRowV2,
  encodeInventoryRowV2,
  encodeInvitationRowV2,
  encodeLocationRowV2,
  encodeMemberRowV2,
  encodeMetaRowV2,
  encodeMutationJournalRowV2,
  encodePromptRowV2,
  encodeQuestMilestoneRowV2,
  encodeQuestProgressRowV2,
  encodeQuestRevisionRowV2,
  encodeQuestRowV2,
  encodeRequestRowV2,
  encodeVillainRowV2,
  parseV2Id,
  type AssetRecordV2,
  type DurableRequestRecord,
} from './rows';
import {
  FAMILY_QUEST_V2_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_NAMES,
  type FamilyQuestV2SheetName,
} from './schema';
import { FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST } from './schema-contract';
import { validateFamilyQuestV2RelationshipIntegrity } from './schema-v2-validation';

const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const T1 = parseIsoDateTime('2026-01-11T00:00:00.000Z');
const D0 = parseIsoDate('2026-02-01');

function tablesWithHeaders(): Record<FamilyQuestV2SheetName, string[][]> {
  const tables = {} as Record<FamilyQuestV2SheetName, string[][]>;
  for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
    tables[name] = [[...FAMILY_QUEST_V2_SHEET_HEADERS[name]]];
  }
  return tables;
}

function columnIndex(sheet: FamilyQuestV2SheetName, column: string): number {
  return FAMILY_QUEST_V2_SHEET_HEADERS[sheet].indexOf(column);
}

function setCell(
  tables: Record<FamilyQuestV2SheetName, string[][]>,
  sheet: FamilyQuestV2SheetName,
  rowIndex: number,
  column: string,
  value: string,
): void {
  const index = columnIndex(sheet, column);
  const row = tables[sheet][rowIndex] as string[];
  row[index] = value;
}

function createRelatedTables(): Record<FamilyQuestV2SheetName, string[][]> {
  const tables = tablesWithHeaders();
  const push = (
    sheet: FamilyQuestV2SheetName,
    row: readonly string[],
  ): void => {
    tables[sheet].push([...row]);
  };
  for (const member of SYNTHETIC_MEMBERS) {
    push(
      'Members',
      encodeMemberRowV2({
        member,
        identity: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id],
      }),
    );
  }
  const character = {
    ...SYNTHETIC_CHARACTERS[0],
    characterClass: 'Keeper',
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
  push('Characters', encodeCharacterRowV2(character));
  push(
    'Abilities',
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
  const quest = SYNTHETIC_FAMILY_QUESTS[0];
  push(
    'Quests',
    encodeQuestRowV2({
      ...quest,
      objective: 'Objective',
      dueDate: D0,
      reward: 'Reward',
      sourceBlockId: 'block-quest',
      sourceNote: 'Source note',
    }),
  );
  const started = applyQuestTransitionMutation({
    quest,
    expectedRevision: 1,
    actorMemberId: parseMemberId('member-rowan'),
    occurredAt: T1,
    transition: { type: 'start' },
  });
  push('QuestProgress', encodeQuestProgressRowV2(started.progressEvent));
  push(
    'QuestMilestones',
    encodeQuestMilestoneRowV2({
      id: parseV2Id('milestone-shelves', 'milestone', 'id'),
      questId: quest.id,
      title: 'Sort shelves',
      description: 'Description',
      dueDate: D0,
      isCompleted: false,
      sortOrder: 0,
      sourceBlockId: 'block-milestone',
    }),
  );
  const locationId = parseV2Id('location-library', 'location', 'id');
  push(
    'Locations',
    encodeLocationRowV2({
      id: locationId,
      name: 'Library',
      description: 'Quiet room',
      status: 'visited',
      questId: quest.id,
      revision: 1,
      sourceBlockId: 'block-location',
    }),
  );
  push(
    'Adventures',
    encodeAdventureRowV2({
      id: parseV2Id('adventure-library', 'adventure', 'id'),
      episode: 1,
      title: 'Library lantern',
      questId: quest.id,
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
  push(
    'Inventory',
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
  push(
    'Villains',
    encodeVillainRowV2({
      id: parseV2Id('villain-fog', 'villain', 'id'),
      name: 'The Fog',
      description: 'Loses keys',
      revision: 1,
      sourceBlockId: 'block-villain',
    }),
  );
  push(
    'Prompts',
    encodePromptRowV2({
      id: parseV2Id('prompt-portrait', 'prompt', 'id'),
      name: 'Portrait',
      style: 'rpg',
      prompt: 'Draw a friendly lamp',
      sourceBlockId: 'block-prompt',
    }),
  );
  push(
    'Campaign',
    encodeCampaignRowV2({
      id: parseV2Id('campaign-ember', 'campaign', 'id'),
      title: 'Ember Hollow',
      content: 'Chapter one',
      revision: 1,
      sourceBlockId: 'block-campaign',
    }),
  );
  push('Invitations', encodeInvitationRowV2(SYNTHETIC_INVITATIONS[0]));
  push('Revisions', encodeQuestRevisionRowV2(SYNTHETIC_QUEST_REVISIONS[0]));
  const request: EditorialRequest = {
    id: parseV2Id('request-editorial-1', 'request', 'id'),
    type: 'update-character',
    payload: { field: 'summary' },
    requesterId: parseMemberId('member-robin'),
    requestedAt: T0,
    targetEntityId: character.id,
    targetVersion: 1,
    status: 'pending',
    attemptCount: 0,
    resultReferences: null,
    updatedAt: T0,
    revision: 1,
    idempotencyKey: 'editorial-0001',
  };
  push('Requests', encodeRequestRowV2(request));
  const asset: AssetRecordV2 = {
    id: parseV2Id('asset-synthetic-map', 'asset', 'id'),
    entityType: 'quest',
    entityId: quest.id,
    screen: 'map',
    purpose: 'cover',
    style: 'rpg',
    theme: 'dark',
    driveFileId: 'drive-file-synthetic',
    version: 1,
    altText: 'A friendly map',
    sortOrder: 0,
    enabled: true,
    fileName: 'map.png',
    folder: 'assets/maps',
    sourceBlockId: 'block-asset',
    sourceReference: 'source-ref',
    sha256: 'c'.repeat(64),
    ownerMemberId: parseMemberId('member-rowan'),
    kind: 'image',
    mediaType: 'image/png',
    byteSize: 1024,
    storageProvider: 'synthetic',
    visibility: 'private',
    createdAt: T0,
  };
  push('Assets', encodeAssetRowV2(asset));
  push(
    'GuideBlocks',
    encodeGuideBlockRowV2({
      blockId: 'guide-block-1',
      sortOrder: 0,
      markdown: '# Guide',
      sourcePage: 'page-1',
      sourceSequence: 1,
    }),
  );
  tables.Meta = [[...FAMILY_QUEST_V2_SHEET_HEADERS.Meta]];
  push('Meta', encodeMetaRowV2('schemaVersion', '2'));
  push('Meta', encodeMetaRowV2('layoutName', 'family-quest'));
  push(
    'Meta',
    encodeMetaRowV2('schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST),
  );
  push('Meta', encodeMetaRowV2('initializedAt', T0));
  const journal: DurableRequestRecord = {
    requestKey: '["member:member-robin","journal-0001"]',
    actorKey: 'member:member-robin',
    idempotencyKey: 'journal-0001',
    operation: 'transitionQuest',
    fingerprint: 'd'.repeat(64),
    status: 'completed',
    createdAt: T0,
    updatedAt: T1,
    result: { accepted: true },
  };
  push('MutationJournal', encodeMutationJournalRowV2(journal));
  return tables;
}

function cloneTables(
  tables: Record<FamilyQuestV2SheetName, string[][]>,
): Record<FamilyQuestV2SheetName, string[][]> {
  return JSON.parse(JSON.stringify(tables)) as Record<
    FamilyQuestV2SheetName,
    string[][]
  >;
}

describe('Family Quest v2 relationship and field integrity', () => {
  it('accepts a linked v2 schema and preserves every row and field', () => {
    const tables = createRelatedTables();
    const rawBefore = JSON.stringify(tables);
    const decoded = validateFamilyQuestV2RelationshipIntegrity(tables);
    expect(JSON.stringify(tables)).toBe(rawBefore);
    expect(decoded.Characters[0]).toMatchObject({
      id: SYNTHETIC_CHARACTERS[0].id,
      characterClass: 'Keeper',
      summary: 'Synthetic summary',
      revision: 1,
    });
    expect(decoded.Assets[0]).toMatchObject({
      id: 'asset-synthetic-map',
      driveFileId: 'drive-file-synthetic',
      sha256: 'c'.repeat(64),
    });
    expect(decoded.MutationJournal[0]).toMatchObject({
      requestKey: '["member:member-robin","journal-0001"]',
      result: { accepted: true },
    });
  });

  it('accepts disabled placeholder assets without enabled-only metadata', () => {
    const tables = createRelatedTables();
    tables.Assets.push(
      encodeAssetRowV2({
        id: parseV2Id('asset-disabled-placeholder', 'asset', 'id'),
        purpose: 'avatar',
        style: 'pixel',
        theme: 'any',
        version: 1,
        sortOrder: 0,
        enabled: false,
      }),
    );
    expect(
      validateFamilyQuestV2RelationshipIntegrity(tables).Assets,
    ).toHaveLength(2);
  });

  it('rejects broken references, duplicate bindings, invalid lifecycle and enabled asset metadata', () => {
    const cases: readonly {
      readonly label: string;
      readonly mutate: (
        tables: Record<FamilyQuestV2SheetName, string[][]>,
      ) => void;
      readonly expected: RegExp;
    }[] = [
      {
        label: 'character missing member',
        mutate: (tables) =>
          setCell(tables, 'Characters', 1, 'memberId', 'member-missing'),
        expected: /Referenced member does not exist/,
      },
      {
        label: 'ability missing character',
        mutate: (tables) =>
          setCell(tables, 'Abilities', 1, 'characterId', 'character-missing'),
        expected: /Ability characterId references a missing character/,
      },
      {
        label: 'quest missing creator',
        mutate: (tables) =>
          setCell(tables, 'Quests', 1, 'createdByMemberId', 'member-missing'),
        expected: /Referenced member does not exist/,
      },
      {
        label: 'progress missing quest',
        mutate: (tables) =>
          setCell(tables, 'QuestProgress', 1, 'questId', 'quest-missing'),
        expected: /QuestProgress questId references a missing quest/,
      },
      {
        label: 'progress missing actor',
        mutate: (tables) =>
          setCell(tables, 'QuestProgress', 1, 'actorId', 'member-missing'),
        expected: /Referenced member does not exist/,
      },
      {
        label: 'progress missing related event',
        mutate: (tables) =>
          setCell(
            tables,
            'QuestProgress',
            1,
            'relatedEventId',
            'progress-missing',
          ),
        expected: /relatedEventId references a missing event/,
      },
      {
        label: 'milestone missing quest',
        mutate: (tables) =>
          setCell(tables, 'QuestMilestones', 1, 'questId', 'quest-missing'),
        expected: /QuestMilestone questId references a missing quest/,
      },
      {
        label: 'adventure missing quest',
        mutate: (tables) =>
          setCell(tables, 'Adventures', 1, 'questId', 'quest-missing'),
        expected: /Adventure questId references a missing quest/,
      },
      {
        label: 'adventure missing location',
        mutate: (tables) =>
          setCell(tables, 'Adventures', 1, 'locationId', 'location-missing'),
        expected: /Adventure locationId references a missing location/,
      },
      {
        label: 'inventory missing character',
        mutate: (tables) =>
          setCell(tables, 'Inventory', 1, 'characterId', 'character-missing'),
        expected: /Inventory characterId references a missing character/,
      },
      {
        label: 'location missing quest',
        mutate: (tables) =>
          setCell(tables, 'Locations', 1, 'questId', 'quest-missing'),
        expected: /Location questId references a missing quest/,
      },
      {
        label: 'invitation missing issuer',
        mutate: (tables) =>
          setCell(tables, 'Invitations', 1, 'issuerId', 'member-missing'),
        expected: /Referenced member does not exist/,
      },
      {
        label: 'invitation missing claimedBy',
        mutate: (tables) =>
          setCell(tables, 'Invitations', 1, 'claimedBy', 'member-missing'),
        expected: /Referenced member does not exist/,
      },
      {
        label: 'duplicate pending invitation recipient',
        mutate: (tables) => {
          const row = [...(tables.Invitations[1] as string[])];
          row[columnIndex('Invitations', 'id')] = 'invitation-synthetic-9';
          row[columnIndex('Invitations', 'tokenHash')] = 'b'.repeat(64);
          tables.Invitations.push(row);
        },
        expected: /Pending invitation recipient identities must be unique/,
      },
      {
        label: 'duplicate invitation token hash',
        mutate: (tables) => {
          const row = [...(tables.Invitations[1] as string[])];
          row[columnIndex('Invitations', 'id')] = 'invitation-synthetic-9';
          row[columnIndex('Invitations', 'recipientIdentitySubject')] =
            'synthetic-other';
          tables.Invitations.push(row);
        },
        expected: /Invitation token hashes must be unique/,
      },
      {
        label: 'duplicate member identity binding',
        mutate: (tables) => {
          const row = [...(tables.Members[1] as string[])];
          row[columnIndex('Members', 'id')] = 'member-clone';
          row[columnIndex('Members', 'displayName')] = 'Clone';
          tables.Members.push(row);
        },
        expected: /Member identity bindings must be unique/,
      },
      {
        label: 'revision missing actor',
        mutate: (tables) =>
          setCell(tables, 'Revisions', 1, 'actorId', 'member-missing'),
        expected: /Referenced member does not exist/,
      },
      {
        label: 'revision missing entity',
        mutate: (tables) =>
          setCell(tables, 'Revisions', 1, 'entityId', 'quest-missing'),
        expected: /Revision entityId references a missing entity/,
      },
      {
        label: 'revision unsupported entity type',
        mutate: (tables) =>
          setCell(tables, 'Revisions', 1, 'entityType', 'unknown-type'),
        expected: /Revision entityType is not supported/,
      },
      {
        label: 'quest revision missing snapshot',
        mutate: (tables) => setCell(tables, 'Revisions', 1, 'snapshot', ''),
        expected: /Quest revision requires schemaVersion and a full snapshot/,
      },
      {
        label: 'quest revision mismatched snapshot',
        mutate: (tables) =>
          setCell(
            tables,
            'Revisions',
            1,
            'snapshot',
            JSON.stringify({
              ...SYNTHETIC_FAMILY_QUESTS[0],
              id: 'quest-other',
            }),
          ),
        expected: /Quest revision snapshot is invalid or mismatched/,
      },
      {
        label: 'request missing requester',
        mutate: (tables) =>
          setCell(tables, 'Requests', 1, 'requesterId', 'member-missing'),
        expected: /Referenced member does not exist/,
      },
      {
        label: 'request missing target',
        mutate: (tables) =>
          setCell(tables, 'Requests', 1, 'targetEntityId', 'character-missing'),
        expected: /Request targetEntityId references a missing entity/,
      },
      {
        label: 'asset missing owner',
        mutate: (tables) =>
          setCell(tables, 'Assets', 1, 'ownerMemberId', 'member-missing'),
        expected: /Referenced member does not exist/,
      },
      {
        label: 'asset missing entity',
        mutate: (tables) =>
          setCell(tables, 'Assets', 1, 'entityId', 'quest-missing'),
        expected: /Asset entityId references a missing entity/,
      },
      {
        label: 'enabled asset missing drive file',
        mutate: (tables) => setCell(tables, 'Assets', 1, 'driveFileId', ''),
        expected: /Enabled asset requires an environment-local Drive file ID/,
      },
      {
        label: 'enabled asset missing screen and entity',
        mutate: (tables) => {
          setCell(tables, 'Assets', 1, 'screen', '');
          setCell(tables, 'Assets', 1, 'entityId', '');
        },
        expected:
          /Enabled asset requires a validated entity reference or screen/,
      },
      {
        label: 'enabled asset unsupported media type',
        mutate: (tables) =>
          setCell(tables, 'Assets', 1, 'mediaType', 'application/pdf'),
        expected: /Enabled asset MIME type is not supported/,
      },
      {
        label: 'enabled asset mismatched file extension',
        mutate: (tables) => setCell(tables, 'Assets', 1, 'fileName', 'map.txt'),
        expected: /Enabled asset fileName does not match its MIME type/,
      },
      {
        label: 'enabled asset missing verified metadata',
        mutate: (tables) => setCell(tables, 'Assets', 1, 'sha256', ''),
        expected: /Enabled asset requires verified metadata/,
      },
      {
        label: 'mutation journal duplicate actor key',
        mutate: (tables) => {
          const row = [...(tables.MutationJournal[1] as string[])];
          row[columnIndex('MutationJournal', 'requestKey')] =
            '["member:member-robin","journal-key-2"]';
          tables.MutationJournal.push(row);
        },
        expected: /MutationJournal entries must be unique/,
      },
      {
        label: 'mutation journal timestamp ordering',
        mutate: (tables) =>
          setCell(
            tables,
            'MutationJournal',
            1,
            'updatedAt',
            '2026-01-09T00:00:00.000Z',
          ),
        expected: /MutationJournal updatedAt must not precede createdAt/,
      },
    ];
    for (const testCase of cases) {
      const tables = cloneTables(createRelatedTables());
      testCase.mutate(tables);
      expect(() => validateFamilyQuestV2RelationshipIntegrity(tables)).toThrow(
        testCase.expected as RegExp,
      );
    }
  });

  it('rejects cross-quest progress links and mismatched accepted invitation identities', () => {
    const nextQuest = SYNTHETIC_FAMILY_QUESTS[1];
    const crossQuestTables = cloneTables(createRelatedTables());
    crossQuestTables.Quests.push(encodeQuestRowV2(nextQuest));
    const nextProgress = {
      id: parseProgressEventId('progress-other-quest-1'),
      questId: nextQuest.id,
      revision: 1,
      type: 'started' as const,
      actorMemberId: parseMemberId('member-sage'),
      occurredAt: T1,
      previousStatus: 'open' as const,
      newStatus: 'in-progress' as const,
    };
    crossQuestTables.QuestProgress.push(encodeQuestProgressRowV2(nextProgress));
    setCell(
      crossQuestTables,
      'QuestProgress',
      1,
      'relatedEventId',
      nextProgress.id,
    );
    expect(() =>
      validateFamilyQuestV2RelationshipIntegrity(crossQuestTables),
    ).toThrow(/relatedEventId references an event for a different quest/);

    const acceptedTables = cloneTables(createRelatedTables());
    setCell(acceptedTables, 'Invitations', 1, 'status', 'accepted');
    setCell(acceptedTables, 'Invitations', 1, 'claimedBy', 'member-rowan');
    setCell(acceptedTables, 'Invitations', 1, 'claimedAt', T1);
    expect(() =>
      validateFamilyQuestV2RelationshipIntegrity(acceptedTables),
    ).toThrow(/Accepted invitation recipient identity must match/);
    setCell(
      acceptedTables,
      'Invitations',
      1,
      'recipientIdentitySubject',
      'synthetic-rowan',
    );
    expect(
      validateFamilyQuestV2RelationshipIntegrity(acceptedTables).Invitations,
    ).toHaveLength(1);
  });
});
