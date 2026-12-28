import { DomainValidationError } from './errors';
import {
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
} from './fixtures';
import { parseMemberId, parseProgressEventId } from './ids';
import type { Quest } from './models';
import { applyQuestTransition } from './transitions';
import {
  assertEnum,
  assertNonNegativeInteger,
  assertOptionalText,
  assertPositiveInteger,
  assertRecord,
  assertSha256Hex,
  assertText,
  assertValidAssetMetadata,
  assertValidCharacter,
  assertValidEditorialRequest,
  assertValidInvitation,
  assertValidMember,
  assertValidProgressEvent,
  assertValidQuest,
  assertValidQuestAction,
  assertValidQuestRevision,
  assertValidQuestTransitionRequest,
  parseIsoDate,
  parseIsoDateTime,
  validateIdentity,
} from './validation';

const T4 = parseIsoDateTime('2026-01-05T00:00:00.000Z', 'test');
const T5 = parseIsoDateTime('2026-01-06T00:00:00.000Z', 'test');
const T6 = parseIsoDateTime('2026-01-07T00:00:00.000Z', 'test');
const sageId = parseMemberId('member-sage');
const robinId = parseMemberId('member-robin');

const openQuest = SYNTHETIC_FAMILY_QUESTS[0];
const inProgressQuest = SYNTHETIC_FAMILY_QUESTS[1];
const completedQuest = SYNTHETIC_FAMILY_QUESTS[2];
const completion = completedQuest.completion;
if (completion === null) {
  throw new Error('Synthetic completed fixture is missing completion.');
}
const disputedQuest = applyQuestTransition(completedQuest, 1, {
  type: 'dispute',
  actorMemberId: sageId,
  occurredAt: T4,
  reason: 'Needs review',
});
const upheldQuest = applyQuestTransition(disputedQuest, 2, {
  type: 'resolve-dispute',
  actorMemberId: robinId,
  occurredAt: T5,
  reason: 'Completion upheld',
  outcome: 'upheld-completion',
});
const reopenedQuest = applyQuestTransition(disputedQuest, 2, {
  type: 'resolve-dispute',
  actorMemberId: robinId,
  occurredAt: T5,
  reason: 'Reopen for more context',
  outcome: 'reopened',
});
const reopenedInProgress = applyQuestTransition(reopenedQuest, 3, {
  type: 'start',
  actorMemberId: robinId,
  occurredAt: T6,
});

function expectInvalid(fn: () => unknown): void {
  expect(fn).toThrow(DomainValidationError);
}

describe('validation primitives', () => {
  it('validates objects, enums, text, integers, digests and timestamps', () => {
    expect(assertRecord({ value: 1 }, 'x')).toEqual({ value: 1 });
    expect(assertEnum('admin', ['member', 'admin'], 'role')).toBe('admin');
    expect(assertText('hello', 'field', 1, 10)).toBe('hello');
    expect(assertOptionalText(undefined, 'note', 10)).toBeUndefined();
    expect(assertOptionalText('note', 'note', 10)).toBe('note');
    expect(assertPositiveInteger(2, 'revision')).toBe(2);
    expect(assertSha256Hex('a'.repeat(64), 'hash')).toBe('a'.repeat(64));
    expect(parseIsoDateTime('2026-01-01T00:00:00.000Z', 'time')).toBe(
      '2026-01-01T00:00:00.000Z',
    );
    expect(parseIsoDateTime('2026-01-01T00:00:00.000Z')).toBe(
      '2026-01-01T00:00:00.000Z',
    );
  });

  it('rejects invalid primitive values', () => {
    expectInvalid(() => assertRecord(null, 'x'));
    expectInvalid(() => assertRecord('nope', 'x'));
    expectInvalid(() => assertEnum(1, ['a'], 'x'));
    expectInvalid(() => assertEnum('b', ['a'], 'x'));
    expectInvalid(() => assertText(1, 'x', 1, 5));
    expectInvalid(() => assertText('   ', 'x', 1, 5));
    expectInvalid(() => assertText('abcdef', 'x', 1, 5));
    expectInvalid(() => assertOptionalText(1, 'x', 5));
    expectInvalid(() => assertPositiveInteger('1', 'x'));
    expectInvalid(() => assertPositiveInteger(1.5, 'x'));
    expectInvalid(() => assertPositiveInteger(0, 'x'));
    expectInvalid(() => assertSha256Hex(1, 'x'));
    expectInvalid(() => assertSha256Hex('abc', 'x'));
    expectInvalid(() => parseIsoDateTime(1, 'x'));
    expectInvalid(() => parseIsoDateTime('2026-01-01T00:00:00Z', 'x'));
    expectInvalid(() => parseIsoDateTime('2026-13-01T00:00:00.000Z', 'x'));
    expectInvalid(() => parseIsoDateTime('2026-02-30T00:00:00.000Z', 'x'));
  });
});

describe('model validation', () => {
  it('accepts all valid synthetic and transitioned models', () => {
    expect(assertValidMember(SYNTHETIC_MEMBERS[0])).toEqual(
      SYNTHETIC_MEMBERS[0],
    );
    expect(assertValidCharacter(SYNTHETIC_CHARACTERS[0])).toEqual(
      SYNTHETIC_CHARACTERS[0],
    );
    for (const quest of [
      openQuest,
      inProgressQuest,
      completedQuest,
      disputedQuest,
      upheldQuest,
      reopenedQuest,
      reopenedInProgress,
    ]) {
      expect(assertValidQuest(quest)).toBeTruthy();
    }
    const completionWithoutNote: Quest = {
      ...completedQuest,
      completion: {
        completedByMemberId: sageId,
        completedAt: completion.completedAt,
      },
      completionHistory: [
        {
          completedByMemberId: sageId,
          completedAt: completion.completedAt,
        },
      ],
    };
    expect(assertValidQuest(completionWithoutNote).completion).toEqual({
      completedByMemberId: sageId,
      completedAt: completion.completedAt,
    });
    for (const event of SYNTHETIC_PROGRESS_EVENTS) {
      expect(assertValidProgressEvent(event)).toEqual(event);
    }
    for (const invitation of [
      SYNTHETIC_INVITATIONS[0],
      {
        ...SYNTHETIC_INVITATIONS[0],
        status: 'accepted',
        acceptedByMemberId: parseMemberId('member-rowan'),
      },
      {
        ...SYNTHETIC_INVITATIONS[0],
        status: 'revoked',
        revokedAt: T4,
      },
    ]) {
      expect(assertValidInvitation(invitation)).toBeTruthy();
    }
    expect(assertValidAssetMetadata(SYNTHETIC_ASSETS[0])).toEqual(
      SYNTHETIC_ASSETS[0],
    );
    expect(
      assertValidAssetMetadata({ ...SYNTHETIC_ASSETS[0], questId: null })
        .questId,
    ).toBeNull();
    for (const revision of SYNTHETIC_QUEST_REVISIONS) {
      expect(assertValidQuestRevision(revision)).toEqual(revision);
    }
    expect(assertValidQuestRevision(SYNTHETIC_QUEST_REVISIONS[0])).toEqual(
      SYNTHETIC_QUEST_REVISIONS[0],
    );
    expect(assertValidQuestTransitionRequest({ type: 'start' })).toEqual({
      type: 'start',
    });
    expect(assertValidQuestTransitionRequest({ type: 'complete' })).toEqual({
      type: 'complete',
    });
    expect(
      assertValidQuestTransitionRequest({ type: 'complete', note: 'done' }),
    ).toEqual({ type: 'complete', note: 'done' });
    expect(
      assertValidQuestTransitionRequest({
        type: 'dispute',
        reason: 'missing context',
      }),
    ).toEqual({ type: 'dispute', reason: 'missing context' });
    expect(
      assertValidQuestTransitionRequest({
        type: 'resolve-dispute',
        reason: 'resolved',
        outcome: 'reopened',
      }),
    ).toEqual({
      type: 'resolve-dispute',
      reason: 'resolved',
      outcome: 'reopened',
    });
    expect(
      assertValidQuestAction({
        type: 'start',
        actorMemberId: robinId,
        occurredAt: T4,
      }),
    ).toEqual({
      type: 'start',
      actorMemberId: robinId,
      occurredAt: T4,
    });
    expect(
      assertValidQuestAction({
        type: 'complete',
        actorMemberId: robinId,
        occurredAt: T4,
      }),
    ).toEqual({
      type: 'complete',
      actorMemberId: robinId,
      occurredAt: T4,
    });
    expect(
      assertValidQuestAction({
        type: 'complete',
        actorMemberId: robinId,
        occurredAt: T4,
        note: 'done',
      }),
    ).toMatchObject({ note: 'done' });
    expect(
      assertValidQuestAction({
        type: 'dispute',
        actorMemberId: robinId,
        occurredAt: T4,
        reason: 'review',
      }),
    ).toMatchObject({ reason: 'review' });
    expect(
      assertValidQuestAction({
        type: 'resolve-dispute',
        actorMemberId: robinId,
        occurredAt: T4,
        reason: 'resolve',
        outcome: 'upheld-completion',
      }),
    ).toMatchObject({ outcome: 'upheld-completion' });
  });

  it('rejects malformed member, character and progress event records', () => {
    expectInvalid(() => assertValidMember(null));
    expectInvalid(() =>
      assertValidMember({ ...SYNTHETIC_MEMBERS[0], id: 'Bad' }),
    );
    expectInvalid(() =>
      assertValidMember({ ...SYNTHETIC_MEMBERS[0], displayName: ' ' }),
    );
    expectInvalid(() =>
      assertValidMember({
        ...SYNTHETIC_MEMBERS[0],
        displayName: 'x'.repeat(81),
      }),
    );
    expectInvalid(() =>
      assertValidMember({ ...SYNTHETIC_MEMBERS[0], role: 'owner' }),
    );
    expectInvalid(() =>
      assertValidMember({ ...SYNTHETIC_MEMBERS[0], status: 'disabled' }),
    );
    expectInvalid(() =>
      assertValidMember({ ...SYNTHETIC_MEMBERS[0], createdAt: 'bad' }),
    );

    expectInvalid(() => assertValidCharacter(null));
    expectInvalid(() =>
      assertValidCharacter({ ...SYNTHETIC_CHARACTERS[0], id: 'Bad' }),
    );
    expectInvalid(() =>
      assertValidCharacter({ ...SYNTHETIC_CHARACTERS[0], memberId: 'Bad' }),
    );
    expectInvalid(() =>
      assertValidCharacter({ ...SYNTHETIC_CHARACTERS[0], name: '' }),
    );
    expectInvalid(() =>
      assertValidCharacter({ ...SYNTHETIC_CHARACTERS[0], title: '' }),
    );

    expectInvalid(() => assertValidProgressEvent(null));
    expectInvalid(() =>
      assertValidProgressEvent({ ...SYNTHETIC_PROGRESS_EVENTS[0], id: 'Bad' }),
    );
    expectInvalid(() =>
      assertValidProgressEvent({
        ...SYNTHETIC_PROGRESS_EVENTS[0],
        questId: 'Bad',
      }),
    );
    expectInvalid(() =>
      assertValidProgressEvent({
        ...SYNTHETIC_PROGRESS_EVENTS[0],
        revision: 0,
      }),
    );
    expectInvalid(() =>
      assertValidProgressEvent({
        ...SYNTHETIC_PROGRESS_EVENTS[0],
        type: 'paused',
      }),
    );
    expectInvalid(() =>
      assertValidProgressEvent({
        ...SYNTHETIC_PROGRESS_EVENTS[0],
        actorMemberId: 'Bad',
      }),
    );
    expectInvalid(() =>
      assertValidProgressEvent({
        ...SYNTHETIC_PROGRESS_EVENTS[0],
        occurredAt: 'bad',
      }),
    );
    expectInvalid(() =>
      assertValidProgressEvent({ ...SYNTHETIC_PROGRESS_EVENTS[0], note: ' ' }),
    );
  });

  it('rejects malformed quest fields and state invariants', () => {
    expectInvalid(() => assertValidQuest(null));
    expectInvalid(() =>
      assertValidQuest({ ...openQuest, id: 'Bad', status: 'open' }),
    );
    expectInvalid(() => assertValidQuest({ ...openQuest, title: '' }));
    expectInvalid(() => assertValidQuest({ ...openQuest, description: '' }));
    expectInvalid(() =>
      assertValidQuest({ ...openQuest, status: 'cancelled' }),
    );
    expectInvalid(() => assertValidQuest({ ...openQuest, revision: 0 }));
    expectInvalid(() => assertValidQuest({ ...openQuest, createdAt: 'bad' }));
    expectInvalid(() => assertValidQuest({ ...openQuest, updatedAt: 'bad' }));
    expectInvalid(() =>
      assertValidQuest({ ...openQuest, createdByMemberId: 'Bad' }),
    );
    expectInvalid(() =>
      assertValidQuest({ ...openQuest, completion: { bad: true } }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...openQuest,
        completionHistory: 'not-an-array',
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...openQuest,
        completionHistory: [{ bad: true }],
      }),
    );
    expectInvalid(() =>
      assertValidQuest({ ...openQuest, dispute: { bad: true } }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...openQuest,
        disputeResolution: { bad: true },
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...openQuest,
        completion: {
          ...completion,
          completedByMemberId: 'Bad',
        },
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...openQuest,
        completion: { ...completion, completedAt: 'bad' },
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...openQuest,
        completion: { ...completion, note: ' ' },
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...disputedQuest,
        dispute: {
          ...disputedQuest.dispute,
          disputedByMemberId: 'Bad',
        },
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...disputedQuest,
        dispute: { ...disputedQuest.dispute, disputedAt: 'bad' },
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...disputedQuest,
        dispute: { ...disputedQuest.dispute, reason: ' ' },
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...disputedQuest,
        dispute: {
          ...disputedQuest.dispute,
          originalCompletion: { bad: true },
        },
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...upheldQuest,
        disputeResolution: {
          ...upheldQuest.disputeResolution,
          resolvedByMemberId: 'Bad',
        },
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...upheldQuest,
        disputeResolution: {
          ...upheldQuest.disputeResolution,
          resolvedAt: 'bad',
        },
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...upheldQuest,
        disputeResolution: { ...upheldQuest.disputeResolution, reason: ' ' },
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...upheldQuest,
        disputeResolution: {
          ...upheldQuest.disputeResolution,
          outcome: 'maybe',
        },
      }),
    );

    expectInvalid(() =>
      assertValidQuest({
        ...openQuest,
        completion,
        completionHistory: [completion],
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...openQuest,
        dispute: disputedQuest.dispute,
        disputeResolution: null,
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...openQuest,
        dispute: null,
        disputeResolution: reopenedQuest.disputeResolution,
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...openQuest,
        completion: null,
        status: 'completed',
        dispute: null,
        disputeResolution: null,
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...completedQuest,
        dispute: null,
        disputeResolution: reopenedQuest.disputeResolution,
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...completedQuest,
        dispute: disputedQuest.dispute,
        disputeResolution: null,
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...disputedQuest,
        completion: null,
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...disputedQuest,
        dispute: null,
      }),
    );
    expectInvalid(() =>
      assertValidQuest({
        ...disputedQuest,
        disputeResolution: reopenedQuest.disputeResolution,
      }),
    );
  });

  it('rejects malformed invitations, assets, revisions and transition commands', () => {
    expectInvalid(() => assertValidInvitation(null));
    expectInvalid(() =>
      assertValidInvitation({ ...SYNTHETIC_INVITATIONS[0], id: 'Bad' }),
    );
    expectInvalid(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        recipientLabel: '',
      }),
    );
    expectInvalid(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        recipientIdentityProvider: 'other',
      }),
    );
    expectInvalid(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        recipientIdentitySubject: '',
      }),
    );
    expectInvalid(() =>
      assertValidInvitation({ ...SYNTHETIC_INVITATIONS[0], role: 'owner' }),
    );
    expectInvalid(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        tokenHash: 'short',
      }),
    );
    expectInvalid(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        issuedByMemberId: 'Bad',
      }),
    );
    expectInvalid(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        issuedAt: 'bad',
      }),
    );
    expectInvalid(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        expiresAt: 'bad',
      }),
    );
    expectInvalid(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        expiresAt: SYNTHETIC_INVITATIONS[0].issuedAt,
      }),
    );
    expectInvalid(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        status: 'cancelled',
      }),
    );
    expectInvalid(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        acceptedByMemberId: 'Bad',
      }),
    );
    expectInvalid(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        revokedAt: 'bad',
      }),
    );

    expectInvalid(() => assertValidAssetMetadata(null));
    expectInvalid(() =>
      assertValidAssetMetadata({ ...SYNTHETIC_ASSETS[0], kind: 'video' }),
    );
    expectInvalid(() =>
      assertValidAssetMetadata({
        ...SYNTHETIC_ASSETS[0],
        visibility: 'public',
      }),
    );
    expectInvalid(() =>
      assertValidAssetMetadata({ ...SYNTHETIC_ASSETS[0], id: 'Bad' }),
    );
    expectInvalid(() =>
      assertValidAssetMetadata({ ...SYNTHETIC_ASSETS[0], questId: 'Bad' }),
    );
    expectInvalid(() =>
      assertValidAssetMetadata({
        ...SYNTHETIC_ASSETS[0],
        ownerMemberId: 'Bad',
      }),
    );
    expectInvalid(() =>
      assertValidAssetMetadata({ ...SYNTHETIC_ASSETS[0], mediaType: '' }),
    );
    expectInvalid(() =>
      assertValidAssetMetadata({ ...SYNTHETIC_ASSETS[0], byteSize: 0 }),
    );
    expectInvalid(() =>
      assertValidAssetMetadata({
        ...SYNTHETIC_ASSETS[0],
        checksumSha256: 'abc',
      }),
    );
    expectInvalid(() =>
      assertValidAssetMetadata({
        ...SYNTHETIC_ASSETS[0],
        storageProvider: 'dropbox',
      }),
    );
    expectInvalid(() =>
      assertValidAssetMetadata({ ...SYNTHETIC_ASSETS[0], storageKey: '' }),
    );
    expectInvalid(() =>
      assertValidAssetMetadata({ ...SYNTHETIC_ASSETS[0], createdAt: 'bad' }),
    );

    expectInvalid(() => assertValidQuestRevision(null));
    expectInvalid(() =>
      assertValidQuestRevision({
        ...SYNTHETIC_QUEST_REVISIONS[0],
        schemaVersion: 3,
      }),
    );
    expectInvalid(() =>
      assertValidQuestRevision({
        ...SYNTHETIC_QUEST_REVISIONS[0],
        id: 'Bad',
      }),
    );
    expectInvalid(() =>
      assertValidQuestRevision({
        ...SYNTHETIC_QUEST_REVISIONS[0],
        questId: 'Bad',
      }),
    );
    expectInvalid(() =>
      assertValidQuestRevision({
        ...SYNTHETIC_QUEST_REVISIONS[0],
        revision: 0,
      }),
    );
    expectInvalid(() =>
      assertValidQuestRevision({
        ...SYNTHETIC_QUEST_REVISIONS[0],
        action: 'paused',
      }),
    );
    expectInvalid(() =>
      assertValidQuestRevision({
        ...SYNTHETIC_QUEST_REVISIONS[0],
        actorMemberId: 'Bad',
      }),
    );
    expectInvalid(() =>
      assertValidQuestRevision({
        ...SYNTHETIC_QUEST_REVISIONS[0],
        recordedAt: 'bad',
      }),
    );
    expectInvalid(() =>
      assertValidQuestRevision({
        ...SYNTHETIC_QUEST_REVISIONS[0],
        snapshot: { ...openQuest, title: '' },
      }),
    );
    expectInvalid(() =>
      assertValidQuestRevision({
        ...SYNTHETIC_QUEST_REVISIONS[0],
        snapshot: SYNTHETIC_FAMILY_QUESTS[1],
      }),
    );
    expectInvalid(() =>
      assertValidQuestRevision({
        ...SYNTHETIC_QUEST_REVISIONS[0],
        revision: 2,
        snapshot: { ...openQuest, revision: 1 },
      }),
    );

    expectInvalid(() => assertValidQuestTransitionRequest(null));
    expectInvalid(() => assertValidQuestTransitionRequest({ type: 'cancel' }));
    expectInvalid(() =>
      assertValidQuestTransitionRequest({ type: 'complete', note: ' ' }),
    );
    expectInvalid(() =>
      assertValidQuestTransitionRequest({ type: 'dispute', reason: '' }),
    );
    expectInvalid(() =>
      assertValidQuestTransitionRequest({
        type: 'resolve-dispute',
        reason: ' ',
        outcome: 'reopened',
      }),
    );
    expectInvalid(() =>
      assertValidQuestTransitionRequest({
        type: 'resolve-dispute',
        reason: 'resolved',
        outcome: 'unknown',
      }),
    );

    expectInvalid(() => assertValidQuestAction(null));
    expectInvalid(() =>
      assertValidQuestAction({
        type: 'cancel',
        actorMemberId: robinId,
        occurredAt: T4,
      }),
    );
    expectInvalid(() =>
      assertValidQuestAction({
        type: 'start',
        actorMemberId: 'Bad',
        occurredAt: T4,
      }),
    );
    expectInvalid(() =>
      assertValidQuestAction({
        type: 'start',
        actorMemberId: robinId,
        occurredAt: 'bad',
      }),
    );
    expectInvalid(() =>
      assertValidQuestAction({
        type: 'complete',
        actorMemberId: robinId,
        occurredAt: T4,
        note: ' ',
      }),
    );
    expectInvalid(() =>
      assertValidQuestAction({
        type: 'dispute',
        actorMemberId: robinId,
        occurredAt: T4,
        reason: ' ',
      }),
    );
    expectInvalid(() =>
      assertValidQuestAction({
        type: 'resolve-dispute',
        actorMemberId: robinId,
        occurredAt: T4,
        reason: ' ',
        outcome: 'reopened',
      }),
    );
    expectInvalid(() =>
      assertValidQuestAction({
        type: 'resolve-dispute',
        actorMemberId: robinId,
        occurredAt: T4,
        reason: 'resolved',
        outcome: 'invalid',
      }),
    );
  });

  it('validates verified identity provider and subject', () => {
    expect(
      validateIdentity({ provider: 'github', subject: 'synthetic-user' }),
    ).toEqual({ provider: 'github', subject: 'synthetic-user' });
    expect(
      validateIdentity({
        provider: 'microsoft-entra',
        subject: 'synthetic-entra-user',
      }),
    ).toEqual({
      provider: 'microsoft-entra',
      subject: 'synthetic-entra-user',
    });
    expectInvalid(() => validateIdentity(null));
    expectInvalid(() =>
      validateIdentity({ provider: 'google', subject: 'synthetic-user' }),
    );
    expectInvalid(() => validateIdentity({ provider: 'github', subject: ' ' }));
    expectInvalid(() =>
      validateIdentity({ provider: 'github', subject: 'a'.repeat(161) }),
    );
  });
});

describe('v2 schema validation primitives and extended contracts', () => {
  it('validates non-negative integers and date-only values', () => {
    expect(assertNonNegativeInteger(0, 'count')).toBe(0);
    expect(assertNonNegativeInteger(4, 'count')).toBe(4);
    expectInvalid(() => assertNonNegativeInteger('1', 'count'));
    expectInvalid(() => assertNonNegativeInteger(-1, 'count'));
    expectInvalid(() => assertNonNegativeInteger(1.5, 'count'));
    expect(parseIsoDate('2026-02-28')).toBe('2026-02-28');
    expect(parseIsoDate('2026-02-28', 'field')).toBe('2026-02-28');
    expectInvalid(() => parseIsoDate(1));
    expectInvalid(() => parseIsoDate('2026-2-1'));
    expectInvalid(() => parseIsoDate('2026-02-30'));
    expectInvalid(() => parseIsoDate('2026-13-01'));
  });

  it('preserves extended member, character, quest and progress event fields', () => {
    const member = {
      ...SYNTHETIC_MEMBERS[0],
      updatedAt: T4,
      identityProvider: 'github' as const,
      identitySubject: 'synthetic-robin',
    };
    expect(assertValidMember(member)).toEqual(member);
    expectInvalid(() => assertValidMember({ ...member, updatedAt: 'bad' }));
    expectInvalid(() =>
      assertValidMember({
        ...SYNTHETIC_MEMBERS[0],
        identityProvider: 'github',
      }),
    );

    const character = {
      ...SYNTHETIC_CHARACTERS[0],
      memberId: null,
      characterClass: 'Keeper',
      summary: 'Summary',
      signatureAbility: 'Beacon',
      equipment: 'Lamp',
      comicWeakness: 'Naps',
      visualContinuity: 'Cloak',
      personalQuest: 'Quest',
      canonStatus: 'canon',
      revision: 2,
      updatedAt: T4,
      sourceBlockId: 'block-character',
    };
    expect(assertValidCharacter(character)).toEqual(character);
    expectInvalid(() => assertValidCharacter({ ...character, revision: 0 }));
    expectInvalid(() =>
      assertValidCharacter({ ...character, updatedAt: 'bad' }),
    );
    expectInvalid(() =>
      assertValidCharacter({ ...character, sourceBlockId: ' ' }),
    );

    const quest = {
      ...openQuest,
      objective: 'Objective',
      reward: 'Reward',
      dueDate: parseIsoDate('2026-02-01'),
      completedDate: parseIsoDate('2026-02-02'),
      completedByMemberId: sageId,
      sourceBlockId: 'block-quest',
      sourceNote: 'Note',
    };
    expect(assertValidQuest(quest)).toEqual(quest);
    expectInvalid(() => assertValidQuest({ ...quest, dueDate: 'bad' }));
    expectInvalid(() =>
      assertValidQuest({ ...quest, completedDate: '2026-02-30' }),
    );
    expectInvalid(() =>
      assertValidQuest({ ...quest, completedByMemberId: 'Bad' }),
    );
    expectInvalid(() => assertValidQuest({ ...quest, objective: ' ' }));
    expectInvalid(() => assertValidQuest({ ...quest, sourceNote: ' ' }));

    const event = {
      ...SYNTHETIC_PROGRESS_EVENTS[0],
      previousStatus: 'open' as const,
      newStatus: 'in-progress' as const,
      reason: 'Synthetic reason',
      relatedEventId: parseProgressEventId('progress-other'),
      sourceBlockId: 'block-progress',
    };
    expect(assertValidProgressEvent(event)).toEqual(event);
    expectInvalid(() =>
      assertValidProgressEvent({ ...event, previousStatus: 'bad' }),
    );
    expectInvalid(() =>
      assertValidProgressEvent({ ...event, newStatus: 'bad' }),
    );
    expectInvalid(() => assertValidProgressEvent({ ...event, reason: ' ' }));
    expectInvalid(() =>
      assertValidProgressEvent({ ...event, relatedEventId: 'Bad' }),
    );
    expectInvalid(() =>
      assertValidProgressEvent({ ...event, sourceBlockId: ' ' }),
    );
  });

  it('validates invitations with optional labels/claimed timestamps and historic revisions', () => {
    const invitation = {
      ...SYNTHETIC_INVITATIONS[0],
      claimedAt: T4,
    };
    expect(assertValidInvitation(invitation)).toEqual(invitation);
    const withoutLabel = { ...SYNTHETIC_INVITATIONS[0] };
    delete (withoutLabel as { recipientLabel?: string }).recipientLabel;
    expect(assertValidInvitation(withoutLabel)).not.toHaveProperty(
      'recipientLabel',
    );
    expectInvalid(() =>
      assertValidInvitation({ ...invitation, claimedAt: 'bad' }),
    );

    const revision = {
      ...SYNTHETIC_QUEST_REVISIONS[0],
      schemaVersion: 1 as const,
      reason: 'Synthetic reason',
      previousSnapshot: openQuest,
      idempotencyKey: 'synthetic-key',
    };
    expect(assertValidQuestRevision(revision)).toEqual(revision);
    expectInvalid(() => assertValidQuestRevision({ ...revision, reason: ' ' }));
    expectInvalid(() =>
      assertValidQuestRevision({ ...revision, schemaVersion: '1' }),
    );
    expectInvalid(() =>
      assertValidQuestRevision({ ...revision, idempotencyKey: ' ' }),
    );
    expectInvalid(() =>
      assertValidQuestRevision({
        ...revision,
        previousSnapshot: { invalid: true },
      }),
    );
  });

  it('validates editorial requests and rejects malformed or conflicting fields', () => {
    const request = {
      id: 'request-editorial-1',
      type: 'update-character',
      payload: { field: 'summary' },
      requesterId: robinId,
      requestedAt: T4,
      targetEntityId: 'character-luna',
      targetVersion: 0,
      status: 'processing' as const,
      attemptId: 'attempt-1',
      attemptCount: 1,
      claimedAt: T4,
      leaseUntil: T5,
      resultReferences: [{ assetId: 'asset-synthetic-map' }],
      errorSummary: 'Retry scheduled',
      updatedAt: T5,
      revision: 1,
      idempotencyKey: 'editorial-key-1',
      processorId: 'worker-1',
    };
    expect(assertValidEditorialRequest(request)).toEqual(request);
    const minimal = {
      id: 'request-editorial-2',
      type: 'create-note',
      payload: {},
      requesterId: sageId,
      requestedAt: T4,
      status: 'pending' as const,
      attemptCount: 0,
      resultReferences: null,
      updatedAt: T4,
      revision: 1,
      idempotencyKey: 'editorial-key-2',
    };
    expect(assertValidEditorialRequest(minimal)).toEqual(minimal);

    const invalidRequests: readonly unknown[] = [
      null,
      { ...request, payload: [] },
      { ...request, payload: 'not-an-object' },
      { ...request, resultReferences: 'not-an-array' },
      { ...request, resultReferences: [null] },
      { ...request, resultReferences: [[]] },
      { ...request, targetEntityId: ' ' },
      { ...request, targetVersion: -1 },
      { ...request, targetVersion: 1.5 },
      { ...request, attemptId: ' ' },
      { ...request, claimedAt: 'bad' },
      { ...request, leaseUntil: 'bad' },
      { ...request, errorSummary: ' ' },
      { ...request, processorId: robinId },
      { ...request, processorId: ' ' },
      { ...request, id: 'Bad' },
      { ...request, id: `request-${'a'.repeat(80)}` },
      { ...request, type: '' },
      { ...request, requesterId: 'Bad' },
      { ...request, requestedAt: 'bad' },
      { ...request, status: 'unknown' },
      { ...request, attemptCount: -1 },
      { ...request, attemptCount: 1.5 },
      { ...request, updatedAt: 'bad' },
      { ...request, revision: 0 },
      { ...request, idempotencyKey: 'bad key' },
    ];
    for (const invalid of invalidRequests) {
      expectInvalid(() => assertValidEditorialRequest(invalid));
    }
  });
});
