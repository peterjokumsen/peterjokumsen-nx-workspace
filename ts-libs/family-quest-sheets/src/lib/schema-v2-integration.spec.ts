import {
  DomainValidationError,
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
  assertValidQuestRevision,
  parseIsoDate,
  parseIsoDateTime,
  parseMemberId,
  type Ability,
  type Adventure,
  type Campaign,
  type Character,
  type CharacterId,
  type ProgressEventId,
  type QuestId,
} from '@peterjokumsen/family-quest/domain';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  decodeAbilityRowV2,
  decodeAdventureRowV2,
  decodeAssetRow,
  decodeAssetRowV2,
  decodeCampaignRowV2,
  decodeCharacterRow,
  decodeCharacterRowV2,
  decodeGuideBlockRowV2,
  decodeInventoryRowV2,
  decodeInvitationRow,
  decodeInvitationRowV2,
  decodeLocationRowV2,
  decodeMemberRow,
  decodeMemberRowV2,
  decodeMetaRowV2,
  decodeMutationJournalRowV2,
  decodeProgressEventRow,
  decodePromptRowV2,
  decodeQuestMilestoneRowV2,
  decodeQuestProgressRowV2,
  decodeQuestRevisionRow,
  decodeQuestRevisionRowV2,
  decodeQuestRow,
  decodeQuestRowV2,
  decodeRequestRow,
  decodeRequestRowV2,
  decodeRevisionRowV2,
  decodeVillainRowV2,
  encodeAbilityRowV2,
  encodeAdventureRowV2,
  encodeAssetRow,
  encodeAssetRowV2,
  encodeCampaignRowV2,
  encodeCharacterRow,
  encodeCharacterRowV2,
  encodeGuideBlockRowV2,
  encodeInventoryRowV2,
  encodeInvitationRow,
  encodeInvitationRowV2,
  encodeLocationRowV2,
  encodeMemberRow,
  encodeMemberRowV2,
  encodeMetaRowV2,
  encodeMutationJournalRowV2,
  encodeProgressEventRow,
  encodePromptRowV2,
  encodeQuestMilestoneRowV2,
  encodeQuestProgressRowV2,
  encodeQuestRevisionRow,
  encodeQuestRevisionRowV2,
  encodeQuestRow,
  encodeQuestRowV2,
  encodeRequestRow,
  encodeRequestRowV2,
  encodeRevisionRowV2,
  encodeVillainRowV2,
  parseV2Id,
  type AssetRecordV2,
  type DurableRequestRecord,
  type RevisionRecordV2,
  type StoredMember,
} from './rows';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_SHEET_NAMES,
  FAMILY_QUEST_V2_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_NAMES,
  type FamilyQuestV2SheetName,
} from './schema';

const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const T1 = parseIsoDateTime('2026-01-11T00:00:00.000Z');
const T2 = parseIsoDateTime('2026-01-17T00:00:00.000Z');
const D0 = parseIsoDate('2026-02-01');

interface ContractColumn {
  readonly name: string;
  readonly type:
    | 'string'
    | 'integer'
    | 'boolean'
    | 'date'
    | 'datetime'
    | 'json';
  readonly requiredOnNewRow: boolean;
  readonly enum?: readonly string[];
  readonly pattern?: string;
}

interface Contract {
  readonly schemaVersion: number;
  readonly baseline: { readonly sheets: Record<string, readonly string[]> };
  readonly repositoryV1: {
    readonly schemaVersion: number;
    readonly sheets: Record<string, readonly string[]>;
  };
  readonly target: {
    readonly schemaVersion: number;
    readonly sheets: Record<
      string,
      { readonly columns: readonly ContractColumn[] }
    >;
  };
}

const contract = JSON.parse(
  readFileSync(resolve(__dirname, '..', '..', 'schema.json'), 'utf8'),
) as Contract;

interface TabCase {
  readonly name: FamilyQuestV2SheetName;
  readonly row: string[];
  readonly decode: (row: readonly string[]) => unknown;
  readonly encodeRoundTrip: (value: unknown) => string[];
  readonly expected: unknown;
}

function tabCase<T>(
  name: FamilyQuestV2SheetName,
  expected: T,
  encode: (value: T) => string[],
  decode: (row: readonly string[]) => T,
): TabCase {
  return {
    name,
    row: encode(expected),
    decode,
    encodeRoundTrip: (value: unknown) => encode(value as T),
    expected,
  };
}

const fullMember: StoredMember = {
  member: {
    ...SYNTHETIC_MEMBERS[0],
    updatedAt: T0,
    identityProvider: 'github',
    identitySubject: 'synthetic-robin',
  },
  identity: SYNTHETIC_IDENTITIES_BY_MEMBER[SYNTHETIC_MEMBERS[0].id],
  identityProviderSubject: 'github:synthetic-robin',
};

const fullCharacter: Character = {
  ...SYNTHETIC_CHARACTERS[0],
  memberId: SYNTHETIC_MEMBERS[2].id,
  characterClass: 'Lantern Keeper',
  summary: 'Synthetic summary',
  signatureAbility: 'Beacon',
  equipment: 'Lamp',
  comicWeakness: 'Naps',
  visualContinuity: 'Green cloak',
  personalQuest: 'Find the orchard',
  canonStatus: 'canon',
  revision: 3,
  updatedAt: T0,
  sourceBlockId: 'block-character-luna',
};

const fullCompletion = {
  completedByMemberId: parseMemberId('member-sage'),
  completedAt: T1,
  note: 'Synthetic completion',
} as const;

const fullQuest = {
  ...SYNTHETIC_FAMILY_QUESTS[2],
  objective: 'Sort every shelf',
  dueDate: D0,
  reward: 'Sticker',
  completedDate: D0,
  completedByMemberId: parseMemberId('member-sage'),
  revision: 3,
  updatedAt: T2,
  sourceBlockId: 'block-quest-map',
  sourceNote: 'From the guide',
  createdAt: T0,
  createdByMemberId: parseMemberId('member-rowan'),
  completion: fullCompletion,
  completionHistory: [fullCompletion],
  dispute: {
    disputedByMemberId: parseMemberId('member-sage'),
    disputedAt: T1,
    reason: 'Synthetic dispute',
    originalCompletion: fullCompletion,
  },
  disputeResolution: {
    resolvedByMemberId: parseMemberId('member-robin'),
    resolvedAt: T2,
    reason: 'Synthetic resolution',
    outcome: 'upheld-completion' as const,
  },
};

const fullMilestone = {
  id: parseV2Id('milestone-shelves', 'milestone', 'id'),
  questId: parseV2Id<QuestId>('quest-library-map', 'quest', 'questId'),
  title: 'Sort shelves',
  description: 'Sort every shelf',
  dueDate: D0,
  isCompleted: true,
  sortOrder: 2,
  sourceBlockId: 'block-milestone',
};

const fullAdventure: Adventure = {
  id: parseV2Id('adventure-library', 'adventure', 'id'),
  episode: 4,
  title: 'Library lantern',
  questId: parseV2Id('quest-library-map', 'quest', 'questId'),
  locationId: parseV2Id('location-library', 'location', 'locationId'),
  occurredDate: D0,
  description: 'Synthetic adventure',
  newCanon: 'Lanterns are friendly',
  xp: 25,
  status: 'published',
  revision: 3,
  updatedAt: T0,
  sourceBlockId: 'block-adventure',
};

const fullInventory = {
  id: parseV2Id('item-lantern', 'item', 'id'),
  name: 'Lantern',
  rarity: 'common',
  effect: 'Glows',
  characterId: parseV2Id<CharacterId>(
    'character-luna',
    'character',
    'characterId',
  ),
  revision: 2,
  sourceBlockId: 'block-item',
};

const fullLocation = {
  id: parseV2Id('location-library', 'location', 'id'),
  name: 'Library',
  description: 'Quiet room',
  status: 'visited',
  questId: parseV2Id<QuestId>('quest-library-map', 'quest', 'questId'),
  revision: 5,
  sourceBlockId: 'block-location',
};

const fullVillain = {
  id: parseV2Id('villain-fog', 'villain', 'id'),
  name: 'The Fog',
  description: 'Loses keys',
  revision: 1,
  sourceBlockId: 'block-villain',
};

const fullPrompt = {
  id: parseV2Id('prompt-portrait', 'prompt', 'id'),
  name: 'Portrait',
  style: 'cartoon' as const,
  prompt: 'Draw a friendly lamp',
  sourceBlockId: 'block-prompt',
};

const fullCampaign: Campaign = {
  id: parseV2Id('campaign-ember', 'campaign', 'id'),
  title: 'Ember Hollow',
  content: 'Chapter one',
  revision: 2,
  sourceBlockId: 'block-campaign',
};

const fullAsset: AssetRecordV2 = {
  id: parseV2Id('asset-synthetic-map', 'asset', 'id'),
  entityType: 'quest',
  entityId: 'quest-library-map',
  screen: 'map',
  purpose: 'cover',
  style: 'rpg',
  theme: 'dark',
  driveFileId: 'drive-file-synthetic',
  version: 2,
  altText: 'A friendly map',
  sortOrder: 1,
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
  storageProvider: 'google-drive',
  visibility: 'private',
  createdAt: T0,
};

const fullInvitation = {
  ...SYNTHETIC_INVITATIONS[0],
  recipientLabel: 'Synthetic recipient',
  status: 'revoked' as const,
  acceptedByMemberId: parseMemberId('member-sage'),
  claimedAt: T1,
  revokedAt: T1,
};

const fullRevision: RevisionRecordV2 = {
  id: parseV2Id('revision-quest-library-map-2', 'revision', 'id'),
  entityType: 'quest',
  entityId: 'quest-library-map',
  actorId: parseMemberId('member-sage'),
  occurredAt: T0,
  operation: 'completed',
  previousVersion: 1,
  newVersion: 2,
  reason: 'Synthetic completion',
  idempotencyKey: 'synthetic-key-0001',
  schemaVersion: 2,
  snapshot: { id: 'quest-library-map', revision: 2 },
  previousSnapshot: { id: 'quest-library-map', revision: 1 },
};

const fullRequest = {
  id: parseV2Id('request-editorial-1', 'request', 'id'),
  type: 'update-character',
  payload: { field: 'summary', value: 'Synthetic' },
  requesterId: parseMemberId('member-robin'),
  requestedAt: T0,
  targetEntityId: 'character-luna',
  targetVersion: 2,
  status: 'processing' as const,
  attemptId: 'attempt-1',
  attemptCount: 1,
  claimedAt: T0,
  leaseUntil: T1,
  resultReferences: [{ assetId: 'asset-synthetic-map' }],
  errorSummary: 'Retry scheduled',
  updatedAt: T1,
  revision: 2,
  idempotencyKey: 'editorial-key-1',
  processorId: 'worker-synthetic-1',
};

const fullProgressEvent = {
  id: parseV2Id<ProgressEventId>(
    'progress-quest-picnic-meadow-2',
    'progress',
    'id',
  ),
  questId: parseV2Id<QuestId>('quest-picnic-meadow', 'quest', 'questId'),
  revision: 2,
  type: 'started' as const,
  actorMemberId: parseMemberId('member-sage'),
  occurredAt: T0,
  previousStatus: 'open' as const,
  newStatus: 'in-progress' as const,
  reason: 'Synthetic reason',
  note: 'Synthetic note',
  relatedEventId: parseV2Id<ProgressEventId>(
    'progress-quest-picnic-meadow-1',
    'progress',
    'relatedEventId',
  ),
  sourceBlockId: 'block-progress-1',
};

const fullGuideBlock = {
  blockId: 'guide-block-1',
  sortOrder: 0,
  markdown: '# Guide',
  sourcePage: 'page-1',
  sourceSequence: 1,
};

const fullMeta = { key: 'schemaDigest', value: 'a'.repeat(64) };

const fullJournal: DurableRequestRecord = {
  requestKey: '["member:member-robin","synthetic-key-1"]',
  actorKey: 'member:member-robin',
  idempotencyKey: 'synthetic-key-1',
  operation: 'transitionQuest',
  fingerprint: 'd'.repeat(64),
  status: 'completed',
  createdAt: T0,
  updatedAt: T1,
  result: { accepted: true },
};

const tabCases: readonly TabCase[] = [
  tabCase(
    'Characters',
    fullCharacter,
    encodeCharacterRowV2,
    decodeCharacterRowV2,
  ),
  tabCase(
    'Abilities',
    {
      id: parseV2Id('ability-beacon', 'ability', 'id'),
      characterId: parseV2Id('character-luna', 'character', 'characterId'),
      name: 'Beacon',
      description: 'Lights the way',
      isUltimate: true,
      isSignature: true,
      sortOrder: 0,
      revision: 1,
    } satisfies Ability,
    encodeAbilityRowV2,
    decodeAbilityRowV2,
  ),
  tabCase('Quests', fullQuest, encodeQuestRowV2, decodeQuestRowV2),
  tabCase(
    'QuestProgress',
    fullProgressEvent,
    encodeQuestProgressRowV2,
    decodeQuestProgressRowV2,
  ),
  tabCase(
    'QuestMilestones',
    fullMilestone,
    encodeQuestMilestoneRowV2,
    decodeQuestMilestoneRowV2,
  ),
  tabCase(
    'Adventures',
    fullAdventure,
    encodeAdventureRowV2,
    decodeAdventureRowV2,
  ),
  tabCase(
    'Inventory',
    fullInventory,
    encodeInventoryRowV2,
    decodeInventoryRowV2,
  ),
  tabCase('Locations', fullLocation, encodeLocationRowV2, decodeLocationRowV2),
  tabCase('Villains', fullVillain, encodeVillainRowV2, decodeVillainRowV2),
  tabCase('Prompts', fullPrompt, encodePromptRowV2, decodePromptRowV2),
  tabCase('Campaign', fullCampaign, encodeCampaignRowV2, decodeCampaignRowV2),
  tabCase('Members', fullMember, encodeMemberRowV2, decodeMemberRowV2),
  tabCase(
    'Invitations',
    fullInvitation,
    encodeInvitationRowV2,
    decodeInvitationRowV2,
  ),
  tabCase('Revisions', fullRevision, encodeRevisionRowV2, decodeRevisionRowV2),
  tabCase('Requests', fullRequest, encodeRequestRowV2, decodeRequestRowV2),
  tabCase('Assets', fullAsset, encodeAssetRowV2, decodeAssetRowV2),
  tabCase(
    'GuideBlocks',
    fullGuideBlock,
    encodeGuideBlockRowV2,
    decodeGuideBlockRowV2,
  ),
  tabCase(
    'Meta',
    fullMeta,
    ({ key, value }) => encodeMetaRowV2(key, value),
    decodeMetaRowV2,
  ),
  tabCase(
    'MutationJournal',
    fullJournal,
    encodeMutationJournalRowV2,
    decodeMutationJournalRowV2,
  ),
];

function expectDecodeThrows(
  decode: (row: readonly string[]) => unknown,
  row: readonly string[],
): void {
  expect(() => decode(row)).toThrow(DomainValidationError);
}

describe('Family Quest v2 schema integration', () => {
  it('matches the canonical target contract exactly for all 19 tabs and columns', () => {
    expect(contract.schemaVersion).toBe(2);
    expect(FAMILY_QUEST_V2_SHEET_NAMES).toEqual(
      Object.keys(contract.target.sheets),
    );
    expect(FAMILY_QUEST_V2_SHEET_NAMES).toHaveLength(19);
    expect(FAMILY_QUEST_V2_SHEET_NAMES).toContain('Meta');
    expect(FAMILY_QUEST_V2_SHEET_NAMES).toContain('MutationJournal');
    expect(new Set(FAMILY_QUEST_V2_SHEET_NAMES).size).toBe(19);

    let addedColumns = 0;
    for (const [rawName, sheet] of Object.entries(contract.target.sheets)) {
      const name = rawName as FamilyQuestV2SheetName;
      const expected = sheet.columns.map((column) => column.name);
      expect(FAMILY_QUEST_V2_SHEET_HEADERS[name]).toEqual(expected);
      expect(new Set(expected).size).toBe(expected.length);
      const baseline = contract.baseline.sheets[name];
      if (baseline !== undefined) {
        expect(expected.slice(0, baseline.length)).toEqual(baseline);
        addedColumns += expected.length - baseline.length;
      }
    }
    expect(addedColumns).toBe(24);
    expect(tabCases.map((entry) => entry.name)).toEqual([
      ...FAMILY_QUEST_V2_SHEET_NAMES,
    ]);
  });

  it('losslessly round-trips every field across all 19 tabs', () => {
    for (const entry of tabCases) {
      const columns = contract.target.sheets[entry.name]?.columns ?? [];
      expect(entry.row).toHaveLength(columns.length);
      expect(entry.row).toHaveLength(
        FAMILY_QUEST_V2_SHEET_HEADERS[entry.name].length,
      );
      expect(entry.row.every((cell) => cell !== '')).toBe(true);
      const decoded = entry.decode(entry.row);
      expect(decoded).toEqual(entry.expected);
      expect(entry.encodeRoundTrip(decoded)).toEqual(entry.row);
    }
  });

  it('rejects malformed values for every typed schema column across all 19 tabs', () => {
    for (const entry of tabCases) {
      const columns = contract.target.sheets[entry.name]?.columns ?? [];
      expectDecodeThrows(entry.decode, [...entry.row, 'unexpected-extra']);

      columns.forEach((column, index) => {
        if (column.requiredOnNewRow) {
          const missingRequired = [...entry.row];
          missingRequired[index] = '';
          expectDecodeThrows(entry.decode, missingRequired);
        }
        if (column.enum !== undefined) {
          const invalidEnum = [...entry.row];
          invalidEnum[index] = '__invalid__';
          expectDecodeThrows(entry.decode, invalidEnum);
        }
        if (column.pattern !== undefined) {
          const invalidPattern = [...entry.row];
          invalidPattern[index] = 'INVALID_VALUE!';
          expectDecodeThrows(entry.decode, invalidPattern);
        }
        if (column.type === 'boolean') {
          const invalidBoolean = [...entry.row];
          invalidBoolean[index] = 'maybe';
          expectDecodeThrows(entry.decode, invalidBoolean);
        }
        if (column.type === 'integer') {
          const invalidInteger = [...entry.row];
          invalidInteger[index] = 'not-an-integer';
          expectDecodeThrows(entry.decode, invalidInteger);
        }
        if (column.type === 'date') {
          const invalidDate = [...entry.row];
          invalidDate[index] = '2026-02-30';
          expectDecodeThrows(entry.decode, invalidDate);
        }
        if (column.type === 'datetime') {
          const invalidDateTime = [...entry.row];
          invalidDateTime[index] = '2026-01-10';
          expectDecodeThrows(entry.decode, invalidDateTime);
        }
        if (column.type === 'json') {
          const invalidJson = [...entry.row];
          invalidJson[index] = '{broken';
          expectDecodeThrows(entry.decode, invalidJson);
        }
      });
    }
  });

  it('preserves the repository v1 contract and historic v1 revision compatibility', () => {
    expect(contract.repositoryV1.schemaVersion).toBe(1);
    expect(FAMILY_QUEST_SHEET_NAMES).toEqual(
      Object.keys(contract.repositoryV1.sheets),
    );
    for (const [rawName, headers] of Object.entries(
      contract.repositoryV1.sheets,
    )) {
      const name = rawName as keyof typeof FAMILY_QUEST_SHEET_HEADERS;
      expect(FAMILY_QUEST_SHEET_HEADERS[name]).toEqual(headers);
    }

    for (const stored of SYNTHETIC_MEMBERS.map((member) => ({
      member,
      identity: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id],
    }))) {
      expect(decodeMemberRow(encodeMemberRow(stored))).toEqual(stored);
    }
    for (const character of SYNTHETIC_CHARACTERS) {
      expect(decodeCharacterRow(encodeCharacterRow(character))).toEqual(
        character,
      );
    }
    for (const quest of SYNTHETIC_FAMILY_QUESTS) {
      expect(decodeQuestRow(encodeQuestRow(quest))).toEqual(quest);
    }
    for (const event of SYNTHETIC_PROGRESS_EVENTS) {
      expect(decodeProgressEventRow(encodeProgressEventRow(event))).toEqual(
        event,
      );
    }
    for (const revision of SYNTHETIC_QUEST_REVISIONS) {
      expect(decodeQuestRevisionRow(encodeQuestRevisionRow(revision))).toEqual(
        revision,
      );
    }
    for (const invitation of SYNTHETIC_INVITATIONS) {
      expect(decodeInvitationRow(encodeInvitationRow(invitation))).toEqual(
        invitation,
      );
    }
    for (const asset of SYNTHETIC_ASSETS) {
      expect(decodeAssetRow(encodeAssetRow(asset))).toEqual(asset);
    }
    const durable: DurableRequestRecord = {
      requestKey: '["member:member-robin","key-1"]',
      actorKey: 'member:member-robin',
      idempotencyKey: 'key-1',
      operation: 'transitionQuest',
      fingerprint: '{"operation":"transitionQuest"}',
      status: 'completed',
      createdAt: T0,
      updatedAt: T0,
      result: { accepted: true },
    };
    expect(decodeRequestRow(encodeRequestRow(durable))).toEqual(durable);

    const v1RevisionRow = [
      'revision-quest-lantern-hollow-1',
      '1',
      'quest-lantern-hollow',
      '1',
      'initial',
      'member-robin',
      T0,
      JSON.stringify(SYNTHETIC_FAMILY_QUESTS[0]),
    ];
    const persistedV1Revision = decodeQuestRevisionRow(v1RevisionRow);
    expect(persistedV1Revision.schemaVersion).toBe(1);
    expect(persistedV1Revision.snapshot).toEqual(SYNTHETIC_FAMILY_QUESTS[0]);
    expect(assertValidQuestRevision(persistedV1Revision)).toEqual(
      persistedV1Revision,
    );
    expect(
      decodeQuestRevisionRow(encodeQuestRevisionRow(persistedV1Revision)),
    ).toEqual(persistedV1Revision);
    expect(
      decodeQuestRevisionRowV2(encodeQuestRevisionRowV2(persistedV1Revision)),
    ).toEqual(persistedV1Revision);
  });
});
