import {
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
  applyQuestTransitionMutation,
  parseAssetId,
  parseIsoDateTime,
  type AssetMetadata,
  type Invitation,
} from '@peterjokumsen/family-quest/domain';
import {
  decodeAssetRow,
  decodeCharacterRow,
  decodeCharacterRowV2,
  decodeEntityRows,
  decodeInvitationRow,
  decodeMemberRow,
  decodeMemberRowV2,
  decodeProgressEventRow,
  decodeQuestRevisionRow,
  decodeQuestRow,
  decodeRequestRow,
  encodeAssetRow,
  encodeCharacterRow,
  encodeCharacterRowV2,
  encodeEntityTable,
  encodeInvitationRow,
  encodeMemberRow,
  encodeMemberRowV2,
  encodeProgressEventRow,
  encodeQuestRevisionRow,
  encodeQuestRow,
  encodeRequestRow,
  type DurableRequestRecord,
} from './rows';
import { FAMILY_QUEST_SHEET_HEADERS } from './schema';

const createdAt = parseIsoDateTime('2026-01-10T00:00:00.000Z');

describe('Family Quest Sheets row mappers', () => {
  it('round-trips fixtures and filters blank rows', () => {
    for (const member of SYNTHETIC_MEMBERS) {
      const stored = {
        member,
        identity: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id],
      };
      expect(decodeMemberRow(encodeMemberRow(stored))).toEqual(stored);
      expect(() => decodeMemberRowV2(encodeMemberRowV2(stored))).not.toThrow();
    }
    for (const character of SYNTHETIC_CHARACTERS) {
      expect(decodeCharacterRow(encodeCharacterRow(character))).toEqual(
        character,
      );
      expect(() =>
        decodeCharacterRowV2(encodeCharacterRowV2(character)),
      ).not.toThrow();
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

    const table = encodeEntityTable('Members', [
      encodeMemberRow({
        member: SYNTHETIC_MEMBERS[0],
        identity: SYNTHETIC_IDENTITIES_BY_MEMBER[SYNTHETIC_MEMBERS[0].id],
      }),
    ]);
    expect(table[0]).toEqual([...FAMILY_QUEST_SHEET_HEADERS.Members]);
    expect(
      decodeEntityRows(
        [...table, [], new Array<string>(table[0].length).fill('')],
        decodeMemberRow,
      ),
    ).toHaveLength(1);
  });

  it('handles optional quest, event, invitation, asset and request fields', () => {
    const completed = SYNTHETIC_FAMILY_QUESTS[2];
    const disputed = applyQuestTransitionMutation({
      quest: completed,
      expectedRevision: completed.revision,
      actorMemberId: SYNTHETIC_MEMBERS[1].id,
      occurredAt: createdAt,
      transition: { type: 'dispute', reason: 'Synthetic dispute' },
    }).quest;
    const resolved = applyQuestTransitionMutation({
      quest: disputed,
      expectedRevision: disputed.revision,
      actorMemberId: SYNTHETIC_MEMBERS[0].id,
      occurredAt: createdAt,
      transition: {
        type: 'resolve-dispute',
        reason: 'Synthetic resolution',
        outcome: 'upheld-completion',
      },
    }).quest;
    for (const quest of [disputed, resolved]) {
      expect(decodeQuestRow(encodeQuestRow(quest))).toEqual(quest);
    }

    const noteEvent = {
      ...SYNTHETIC_PROGRESS_EVENTS[1],
      note: 'Synthetic note',
    };
    expect(decodeProgressEventRow(encodeProgressEventRow(noteEvent))).toEqual(
      noteEvent,
    );
    const noNoteEvent = {
      ...SYNTHETIC_PROGRESS_EVENTS[0],
    };
    expect(encodeProgressEventRow(noNoteEvent)[6]).toBe('');
    expect(decodeProgressEventRow(encodeProgressEventRow(noNoteEvent))).toEqual(
      noNoteEvent,
    );

    const accepted: Invitation = {
      ...SYNTHETIC_INVITATIONS[0],
      status: 'accepted',
      acceptedByMemberId: SYNTHETIC_MEMBERS[0].id,
    };
    expect(decodeInvitationRow(encodeInvitationRow(accepted))).toEqual(
      accepted,
    );
    const revoked: Invitation = {
      ...SYNTHETIC_INVITATIONS[0],
      status: 'revoked',
      revokedAt: createdAt,
    };
    expect(decodeInvitationRow(encodeInvitationRow(revoked))).toEqual(revoked);

    const unassignedAsset: AssetMetadata = {
      ...SYNTHETIC_ASSETS[0],
      id: parseAssetId('asset-synthetic-unassigned'),
      questId: null,
    };
    expect(encodeAssetRow(unassignedAsset)[1]).toBe('');
    expect(decodeAssetRow(encodeAssetRow(unassignedAsset))).toEqual(
      unassignedAsset,
    );

    const request: DurableRequestRecord = {
      requestKey: '["member:member-robin","key-1"]',
      actorKey: 'member:member-robin',
      idempotencyKey: 'key-1',
      operation: 'transitionQuest',
      fingerprint: '{"operation":"transitionQuest"}',
      status: 'completed',
      createdAt,
      updatedAt: createdAt,
      result: { accepted: true },
    };
    expect(decodeRequestRow(encodeRequestRow(request))).toEqual(request);
    const pending: DurableRequestRecord = { ...request, status: 'pending' };
    expect(decodeRequestRow(encodeRequestRow(pending)).status).toBe('pending');
  });

  it('rejects malformed JSON cells and request rows', () => {
    const questRow = encodeQuestRow(SYNTHETIC_FAMILY_QUESTS[0]);
    questRow[8] = '{broken';
    expect(() => decodeQuestRow(questRow)).toThrow(/valid JSON/);
    questRow[8] = '';
    questRow[9] = '{broken';
    expect(() => decodeQuestRow(questRow)).toThrow(/valid JSON/);

    const revisionRow = encodeQuestRevisionRow(SYNTHETIC_QUEST_REVISIONS[0]);
    revisionRow[7] = '{broken';
    expect(() => decodeQuestRevisionRow(revisionRow)).toThrow(/valid JSON/);

    const requestRow = encodeRequestRow({
      requestKey: '["member:member-robin","key-1"]',
      actorKey: 'member:member-robin',
      idempotencyKey: 'key-1',
      operation: 'transitionQuest',
      fingerprint: 'fingerprint',
      status: 'completed',
      createdAt,
      updatedAt: createdAt,
      result: { ok: true },
    });
    const invalidJson = [...requestRow];
    invalidJson[8] = '{broken';
    expect(() => decodeRequestRow(invalidJson)).toThrow(/valid JSON/);
    const nonObjectResult = [...requestRow];
    nonObjectResult[8] = '"not-object"';
    expect(() => decodeRequestRow(nonObjectResult)).toThrow(
      /must be an object/,
    );
    const invalidStatus = [...requestRow];
    invalidStatus[5] = 'unknown';
    expect(() => decodeRequestRow(invalidStatus)).toThrow(/must be one of/);
  });
});
