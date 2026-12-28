import {
  DomainValidationError,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_QUEST_REVISIONS,
  assertValidQuestRevision,
  parseIsoDate,
  parseIsoDateTime,
  type Character,
  type Member,
  type Quest,
  type QuestRevision,
  type RevisionId,
} from '@peterjokumsen/family-quest/domain';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  decodeCharacterRowV2,
  decodeMemberRowV2,
  decodeQuestRevisionRowV2,
  decodeQuestRowV2,
  decodeRevisionRowV2,
  encodeCharacterRowV2,
  encodeMemberRowV2,
  encodeQuestRevisionRowV2,
  encodeQuestRowV2,
  encodeRevisionRowV2,
  parseV2Boolean,
  parseV2Date,
  parseV2Id,
  parseV2Integer,
  parseV2JsonObjectOrNull,
  type RevisionRecordV2,
  type StoredMember,
} from './rows';
import {
  FAMILY_QUEST_V2_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_NAMES,
} from './schema';

const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const T1 = parseIsoDateTime('2026-01-11T00:00:00.000Z');
const T2 = parseIsoDateTime('2026-01-12T00:00:00.000Z');

function receiverId(value: string): RevisionId {
  return parseV2Id<RevisionId>(value, 'revision', 'revision.id');
}

describe('Family Quest v2 core row mappers', () => {
  it('matches the canonical target schema tabs, names and ordered columns', () => {
    const contract = JSON.parse(
      readFileSync(resolve(__dirname, '..', '..', 'schema.json'), 'utf8'),
    ) as {
      target: {
        sheets: Record<
          string,
          { columns: readonly { readonly name: string }[] }
        >;
      };
    };
    expect(FAMILY_QUEST_V2_SHEET_NAMES).toEqual(
      Object.keys(contract.target.sheets),
    );
    for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
      expect(FAMILY_QUEST_V2_SHEET_HEADERS[name]).toEqual(
        contract.target.sheets[name]?.columns.map((column) => column.name),
      );
    }
  });

  it('round-trips every Member, Character, Quest and Revision v2 field', () => {
    const member: Member = {
      ...SYNTHETIC_MEMBERS[0],
      updatedAt: T1,
      identityProvider: 'github',
      identitySubject: 'synthetic-robin',
    };
    const storedMember: StoredMember = {
      member,
      identity: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id],
      identityProviderSubject: 'github:synthetic-robin',
    };
    const memberRow = encodeMemberRowV2(storedMember);
    expect(memberRow).toHaveLength(
      FAMILY_QUEST_V2_SHEET_HEADERS.Members.length,
    );
    expect(decodeMemberRowV2(memberRow)).toEqual(storedMember);

    const chainedMember: Member = {
      ...SYNTHETIC_MEMBERS[1],
      updatedAt: T2,
      identityProvider: 'microsoft-entra',
      identitySubject: 'synthetic-sage',
    };
    const chainedStored: StoredMember = {
      member: chainedMember,
      identity: SYNTHETIC_IDENTITIES_BY_MEMBER[chainedMember.id],
    };
    expect(decodeMemberRowV2(encodeMemberRowV2(chainedStored))).toEqual(
      chainedStored,
    );

    const character: Character = {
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
      updatedAt: T1,
      sourceBlockId: 'block-character-luna',
    };
    const characterRow = encodeCharacterRowV2(character);
    expect(characterRow).toHaveLength(
      FAMILY_QUEST_V2_SHEET_HEADERS.Characters.length,
    );
    expect(decodeCharacterRowV2(characterRow)).toEqual(character);

    const unlinkedCharacter: Character = {
      id: parseV2Id('character-pet-clover', 'character', 'id'),
      memberId: null,
      name: 'Clover',
      title: 'Companion',
      revision: 1,
    };
    const unlinkedRow = encodeCharacterRowV2(unlinkedCharacter);
    expect(unlinkedRow.at(-1)).toBe('');
    expect(decodeCharacterRowV2(unlinkedRow)).toEqual(unlinkedCharacter);

    const quest: Quest = {
      ...SYNTHETIC_FAMILY_QUESTS[2],
      objective: 'Sort every shelf',
      dueDate: parseIsoDate('2026-02-01'),
      reward: 'Sticker',
      completedDate: parseIsoDate('2026-01-12'),
      completedByMemberId: SYNTHETIC_MEMBERS[1].id,
      sourceBlockId: 'block-quest-map',
      sourceNote: 'From the guide',
    };
    const questRow = encodeQuestRowV2(quest);
    expect(questRow).toHaveLength(FAMILY_QUEST_V2_SHEET_HEADERS.Quests.length);
    expect(decodeQuestRowV2(questRow)).toEqual(quest);

    const revision: RevisionRecordV2 = {
      id: receiverId('revision-quest-library-map-2'),
      entityType: 'quest',
      entityId: 'quest-library-map',
      actorId: SYNTHETIC_MEMBERS[1].id,
      occurredAt: T2,
      operation: 'completed',
      previousVersion: 1,
      newVersion: 2,
      reason: 'Synthetic completion',
      idempotencyKey: 'synthetic-key-0001',
      schemaVersion: 2,
      snapshot: { id: 'quest-library-map', revision: 2 },
      previousSnapshot: { id: 'quest-library-map', revision: 1 },
    };
    const revisionRow = encodeRevisionRowV2(revision);
    expect(revisionRow).toHaveLength(
      FAMILY_QUEST_V2_SHEET_HEADERS.Revisions.length,
    );
    expect(decodeRevisionRowV2(revisionRow)).toEqual(revision);

    const minimalRevision: RevisionRecordV2 = {
      id: receiverId('revision-quest-library-map-3'),
      entityType: 'quest',
      entityId: 'quest-library-map',
      actorId: SYNTHETIC_MEMBERS[0].id,
      occurredAt: T2,
      operation: 'completed',
      newVersion: 3,
      snapshot: null,
      previousSnapshot: null,
    };
    expect(decodeRevisionRowV2(encodeRevisionRowV2(minimalRevision))).toEqual(
      minimalRevision,
    );
  });

  it('maps domain QuestRevision values and accepts persisted v1 revisions', () => {
    const revision = SYNTHETIC_QUEST_REVISIONS[0];
    expect(
      decodeQuestRevisionRowV2(encodeQuestRevisionRowV2(revision)),
    ).toEqual(revision);

    const v1Snapshot = SYNTHETIC_FAMILY_QUESTS[0];
    const persistedV1Revision: QuestRevision = {
      ...revision,
      schemaVersion: 1,
      snapshot: v1Snapshot,
    };
    expect(assertValidQuestRevision(persistedV1Revision)).toEqual(
      persistedV1Revision,
    );
    const decoded = decodeQuestRevisionRowV2(
      encodeRevisionRowV2({
        id: receiverId('revision-quest-lantern-hollow-1'),
        entityType: 'quest',
        entityId: 'quest-lantern-hollow',
        actorId: SYNTHETIC_MEMBERS[0].id,
        occurredAt: revision.recordedAt,
        operation: 'initial',
        newVersion: 1,
        schemaVersion: 1,
        snapshot: v1Snapshot as unknown as Record<string, unknown>,
        previousSnapshot: null,
      }),
    );
    expect(decoded).toEqual(persistedV1Revision);
  });

  it('rejects malformed v2 core rows and primitive cells', () => {
    const memberRow = encodeMemberRowV2({
      member: {
        ...SYNTHETIC_MEMBERS[0],
        updatedAt: T1,
        identityProvider: 'github',
        identitySubject: 'synthetic-robin',
      },
      identity: SYNTHETIC_IDENTITIES_BY_MEMBER[SYNTHETIC_MEMBERS[0].id],
    });
    const badMemberRows = [
      [...memberRow, 'extra'],
      ['bad-id', ...memberRow.slice(1)],
      [...memberRow.slice(0, 7), 'unknown', ...memberRow.slice(8)],
      [...memberRow.slice(0, 8), ''],
      [...memberRow.slice(0, 6), 'not-a-time', ...memberRow.slice(7)],
    ];
    for (const badRow of badMemberRows) {
      expect(() => decodeMemberRowV2(badRow)).toThrow(DomainValidationError);
    }
    expect(() =>
      encodeMemberRowV2({
        member: {
          ...SYNTHETIC_MEMBERS[0],
          identityProvider: 'github',
          identitySubject: 'wrong-subject',
        },
        identity: SYNTHETIC_IDENTITIES_BY_MEMBER[SYNTHETIC_MEMBERS[0].id],
      }),
    ).toThrow(/must match the verified identity/);

    const character: Character = {
      ...SYNTHETIC_CHARACTERS[0],
      revision: 1,
    };
    const characterRow = encodeCharacterRowV2(character);
    expect(() =>
      encodeCharacterRowV2({ ...character, revision: undefined }),
    ).toThrow(/revision is required/);
    expect(() => decodeCharacterRowV2([...characterRow, 'extra'])).toThrow(
      DomainValidationError,
    );
    for (const [index, value] of [
      [0, 'character-'],
      [11, '0'],
      [11, '1.5'],
      [12, '2026-01-10'],
      [14, 'bad-member'],
    ] as const) {
      const bad = [...characterRow];
      bad[index] = value;
      expect(() => decodeCharacterRowV2(bad)).toThrow(DomainValidationError);
    }

    const questRow = encodeQuestRowV2(SYNTHETIC_FAMILY_QUESTS[2]);
    expect(() => decodeQuestRowV2([...questRow, 'extra'])).toThrow(
      DomainValidationError,
    );
    for (const [index, value] of [
      [4, '2026-02-30'],
      [5, 'unknown'],
      [7, 'not-a-date'],
      [15, '{broken'],
      [15, '[]'],
      [16, '{}'],
      [18, '7'],
    ] as const) {
      const bad = [...questRow];
      bad[index] = value;
      expect(() => decodeQuestRowV2(bad)).toThrow(DomainValidationError);
    }

    const revisionRow = encodeRevisionRowV2({
      id: 'revision-quest-library-map-2' as RevisionId,
      entityType: 'quest',
      entityId: 'quest-library-map',
      actorId: SYNTHETIC_MEMBERS[0].id,
      occurredAt: T0,
      operation: 'completed',
      newVersion: 2,
      snapshot: null,
      previousSnapshot: null,
    });
    for (const [index, value] of [
      [0, 'bad-id'],
      [3, 'bad-member'],
      [4, '2026-01-10'],
      [7, '0'],
      [9, 'bad key'],
      [11, '{broken'],
    ] as const) {
      const bad = [...revisionRow];
      bad[index] = value;
      expect(() => decodeRevisionRowV2(bad)).toThrow(DomainValidationError);
    }
    expect(() =>
      decodeQuestRevisionRowV2(
        encodeRevisionRowV2({
          id: 'revision-other' as RevisionId,
          entityType: 'character',
          entityId: 'character-luna',
          actorId: SYNTHETIC_MEMBERS[0].id,
          occurredAt: T0,
          operation: 'created',
          newVersion: 1,
          snapshot: null,
          previousSnapshot: null,
        }),
      ),
    ).toThrow(/entityType must be quest/);
  });

  it('strictly validates shared cell helpers', () => {
    expect(parseV2Boolean('true', 'flag')).toBe(true);
    expect(parseV2Boolean('false', 'flag')).toBe(false);
    expect(() => parseV2Boolean('TRUE', 'flag')).toThrow(DomainValidationError);
    expect(() => parseV2Boolean('', 'flag')).toThrow(DomainValidationError);
    expect(parseV2Integer('0', 'count', 0)).toBe(0);
    expect(() => parseV2Integer('01', 'count', 0)).toThrow(
      DomainValidationError,
    );
    expect(() => parseV2Integer('-1', 'count', 0)).toThrow(
      DomainValidationError,
    );
    expect(() => parseV2Integer('1.5', 'count', 0)).toThrow(
      DomainValidationError,
    );
    expect(parseV2Date('2026-02-28', 'date')).toBe('2026-02-28');
    expect(() => parseV2Date('2026-02-30', 'date')).toThrow(
      DomainValidationError,
    );
    expect(parseV2JsonObjectOrNull('', 'json')).toBeNull();
    expect(parseV2JsonObjectOrNull('{"ok":true}', 'json')).toEqual({
      ok: true,
    });
    expect(() => parseV2JsonObjectOrNull('[]', 'json')).toThrow(
      DomainValidationError,
    );
    expect(() => parseV2JsonObjectOrNull('{bad', 'json')).toThrow(
      DomainValidationError,
    );
    expect(parseV2Id('member-robin', 'member', 'id')).toBe('member-robin');
    expect(() => parseV2Id('character-luna', 'member', 'id')).toThrow(
      DomainValidationError,
    );
  });
});
