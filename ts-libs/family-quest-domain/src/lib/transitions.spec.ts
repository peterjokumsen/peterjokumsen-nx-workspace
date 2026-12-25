import { DomainValidationError, InvalidTransitionError } from './errors';
import { SYNTHETIC_FAMILY_QUESTS } from './fixtures';
import { parseMemberId } from './ids';
import type { Quest, QuestAction, QuestStatus } from './models';
import { applyQuestTransition } from './transitions';
import { parseIsoDateTime } from './validation';

const T4 = parseIsoDateTime('2026-01-05T00:00:00.000Z', 'test');
const T5 = parseIsoDateTime('2026-01-06T00:00:00.000Z', 'test');
const T6 = parseIsoDateTime('2026-01-07T00:00:00.000Z', 'test');
const T7 = parseIsoDateTime('2026-01-08T00:00:00.000Z', 'test');
const T8 = parseIsoDateTime('2026-01-09T00:00:00.000Z', 'test');
const T9 = parseIsoDateTime('2026-01-10T00:00:00.000Z', 'test');

const robinId = parseMemberId('member-robin');
const sageId = parseMemberId('member-sage');
const rowanId = parseMemberId('member-rowan');

const openQuest = SYNTHETIC_FAMILY_QUESTS[0];
const inProgressQuest = SYNTHETIC_FAMILY_QUESTS[1];
const completedQuest = SYNTHETIC_FAMILY_QUESTS[2];

function disputedQuest(): Quest {
  return applyQuestTransition(completedQuest, 1, {
    type: 'dispute',
    actorMemberId: sageId,
    occurredAt: T6,
    reason: 'Missing detail',
  });
}

describe('quest transition rules', () => {
  it('starts an open quest with actor and timestamp attribution', () => {
    const started = applyQuestTransition(openQuest, 1, {
      type: 'start',
      actorMemberId: robinId,
      occurredAt: T4,
    });

    expect(started).toMatchObject({
      id: openQuest.id,
      status: 'in-progress',
      revision: 2,
      updatedAt: T4,
      completion: null,
      completionHistory: [],
      dispute: null,
      disputeResolution: null,
    });
    expect(openQuest.revision).toBe(1);
  });

  it('completes an in-progress quest with and without an optional note', () => {
    const completed = applyQuestTransition(inProgressQuest, 1, {
      type: 'complete',
      actorMemberId: sageId,
      occurredAt: T4,
      note: '  Packed the basket  ',
    });
    expect(completed.status).toBe('completed');
    expect(completed.revision).toBe(2);
    expect(completed.completion).toEqual({
      completedByMemberId: sageId,
      completedAt: T4,
      note: 'Packed the basket',
    });
    expect(completed.completionHistory).toEqual([completed.completion]);

    const withoutNote = applyQuestTransition(inProgressQuest, 1, {
      type: 'complete',
      actorMemberId: sageId,
      occurredAt: T4,
    });
    expect(withoutNote.completion).toEqual({
      completedByMemberId: sageId,
      completedAt: T4,
    });
  });

  it('models dispute attribution, original completion history and resolution outcomes', () => {
    const disputed = applyQuestTransition(completedQuest, 1, {
      type: 'dispute',
      actorMemberId: rowanId,
      occurredAt: T6,
      reason: '  Needs another look  ',
    });
    expect(disputed.status).toBe('disputed');
    expect(disputed.completion).toEqual(completedQuest.completion);
    expect(disputed.completionHistory).toEqual(
      completedQuest.completionHistory,
    );
    expect(disputed.dispute).toEqual({
      disputedByMemberId: rowanId,
      disputedAt: T6,
      reason: 'Needs another look',
      originalCompletion: completedQuest.completion,
    });
    expect(disputed.disputeResolution).toBeNull();

    const upheld = applyQuestTransition(disputed, 2, {
      type: 'resolve-dispute',
      actorMemberId: robinId,
      occurredAt: T7,
      reason: '  Upheld original completion  ',
      outcome: 'upheld-completion',
    });
    expect(upheld.status).toBe('completed');
    expect(upheld.completion).toEqual(completedQuest.completion);
    expect(upheld.completionHistory).toEqual(completedQuest.completionHistory);
    expect(upheld.dispute).toEqual(disputed.dispute);
    expect(upheld.disputeResolution).toEqual({
      resolvedByMemberId: robinId,
      resolvedAt: T7,
      reason: 'Upheld original completion',
      outcome: 'upheld-completion',
    });

    const reopened = applyQuestTransition(disputed, 2, {
      type: 'resolve-dispute',
      actorMemberId: robinId,
      occurredAt: T7,
      reason: 'Reopen for more context',
      outcome: 'reopened',
    });
    expect(reopened.status).toBe('open');
    expect(reopened.completion).toBeNull();
    expect(reopened.completionHistory).toEqual(
      completedQuest.completionHistory,
    );
    expect(reopened.dispute).toEqual(disputed.dispute);
    expect(reopened.disputeResolution).toMatchObject({
      outcome: 'reopened',
      reason: 'Reopen for more context',
    });
  });

  it('supports a full reopen and re-completion cycle while keeping original history', () => {
    const started = applyQuestTransition(openQuest, 1, {
      type: 'start',
      actorMemberId: robinId,
      occurredAt: T4,
    });
    const completed = applyQuestTransition(started, 2, {
      type: 'complete',
      actorMemberId: rowanId,
      occurredAt: T5,
      note: 'First completion',
    });
    const disputed = applyQuestTransition(completed, 3, {
      type: 'dispute',
      actorMemberId: sageId,
      occurredAt: T6,
      reason: 'Check evidence',
    });
    const reopened = applyQuestTransition(disputed, 4, {
      type: 'resolve-dispute',
      actorMemberId: robinId,
      occurredAt: T7,
      reason: 'Reopened',
      outcome: 'reopened',
    });
    const restarted = applyQuestTransition(reopened, 5, {
      type: 'start',
      actorMemberId: rowanId,
      occurredAt: T8,
    });
    const completedAgain = applyQuestTransition(restarted, 6, {
      type: 'complete',
      actorMemberId: rowanId,
      occurredAt: T9,
    });

    expect(completedAgain.status).toBe('completed');
    expect(completedAgain.revision).toBe(7);
    expect(completedAgain.completionHistory).toHaveLength(2);
    expect(completedAgain.completionHistory[0]).toEqual({
      completedByMemberId: rowanId,
      completedAt: T5,
      note: 'First completion',
    });
    expect(completedAgain.completion).toEqual({
      completedByMemberId: rowanId,
      completedAt: T9,
    });
    expect(completedAgain.dispute).toBeNull();
    expect(completedAgain.disputeResolution).toBeNull();
  });

  it.each([
    ['in-progress', 'start'],
    ['completed', 'start'],
    ['disputed', 'start'],
    ['open', 'complete'],
    ['completed', 'complete'],
    ['disputed', 'complete'],
    ['open', 'dispute'],
    ['in-progress', 'dispute'],
    ['disputed', 'dispute'],
    ['open', 'resolve-dispute'],
    ['in-progress', 'resolve-dispute'],
    ['completed', 'resolve-dispute'],
  ] as const)('rejects invalid transition %s -> %s', (status, actionType) => {
    const questByStatus: Record<QuestStatus, Quest> = {
      open: openQuest,
      'in-progress': inProgressQuest,
      completed: completedQuest,
      disputed: disputedQuest(),
    };
    const actionByType: Record<QuestAction['type'], QuestAction> = {
      start: { type: 'start', actorMemberId: robinId, occurredAt: T4 },
      complete: {
        type: 'complete',
        actorMemberId: robinId,
        occurredAt: T4,
      },
      dispute: {
        type: 'dispute',
        actorMemberId: robinId,
        occurredAt: T4,
        reason: 'review',
      },
      'resolve-dispute': {
        type: 'resolve-dispute',
        actorMemberId: robinId,
        occurredAt: T4,
        reason: 'resolve',
        outcome: 'reopened',
      },
    };

    expect(() =>
      applyQuestTransition(
        questByStatus[status],
        questByStatus[status].revision,
        actionByType[actionType],
      ),
    ).toThrow(InvalidTransitionError);
  });

  it('rejects stale revisions before applying the transition', () => {
    expect(() =>
      applyQuestTransition(openQuest, 2, {
        type: 'start',
        actorMemberId: robinId,
        occurredAt: T4,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'revision-conflict',
        details: {
          entityId: openQuest.id,
          expectedRevision: 2,
          actualRevision: 1,
        },
      }),
    );
    expect(() =>
      applyQuestTransition(openQuest, 1, {
        type: 'start',
        actorMemberId: robinId,
        occurredAt: T4,
      }),
    ).not.toThrow();
  });

  it('validates quest, expected revision and action inputs', () => {
    expect(() =>
      applyQuestTransition({ ...openQuest, title: '' }, 1, {
        type: 'start',
        actorMemberId: robinId,
        occurredAt: T4,
      }),
    ).toThrow(DomainValidationError);
    expect(() =>
      applyQuestTransition(openQuest, 0, {
        type: 'start',
        actorMemberId: robinId,
        occurredAt: T4,
      }),
    ).toThrow(DomainValidationError);
    expect(() =>
      applyQuestTransition(openQuest, 1, {
        type: 'dispute',
        actorMemberId: robinId,
        occurredAt: T4,
        reason: '',
      }),
    ).toThrow(DomainValidationError);
    expect(() =>
      applyQuestTransition(openQuest, 1, {
        type: 'start',
        actorMemberId: 'Bad' as typeof robinId,
        occurredAt: T4,
      }),
    ).toThrow(DomainValidationError);
  });
});
