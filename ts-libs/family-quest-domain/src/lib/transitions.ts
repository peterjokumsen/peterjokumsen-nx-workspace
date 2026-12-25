import { InvalidTransitionError, RevisionConflictError } from './errors';
import type {
  Quest,
  QuestAction,
  QuestCompletion,
  QuestDispute,
  QuestDisputeResolution,
  QuestStatus,
} from './models';
import {
  assertPositiveInteger,
  assertValidQuest,
  assertValidQuestAction,
} from './validation';

function nextQuestStatus(
  status: QuestStatus,
  action: QuestAction,
): QuestStatus {
  switch (action.type) {
    case 'start':
      if (status === 'open') {
        return 'in-progress';
      }
      break;
    case 'complete':
      if (status === 'in-progress') {
        return 'completed';
      }
      break;
    case 'dispute':
      if (status === 'completed') {
        return 'disputed';
      }
      break;
    case 'resolve-dispute':
      if (status === 'disputed') {
        return action.outcome === 'upheld-completion' ? 'completed' : 'open';
      }
      break;
  }
  throw new InvalidTransitionError(status, action.type);
}

export function applyQuestTransition(
  quest: Quest,
  expectedRevision: number,
  action: QuestAction,
): Quest {
  const validatedQuest = assertValidQuest(quest);
  assertPositiveInteger(expectedRevision, 'expectedRevision');
  const validatedAction = assertValidQuestAction(action);

  if (validatedQuest.revision !== expectedRevision) {
    throw new RevisionConflictError(
      validatedQuest.id,
      expectedRevision,
      validatedQuest.revision,
    );
  }

  const status = nextQuestStatus(validatedQuest.status, validatedAction);
  const base: Quest = {
    ...validatedQuest,
    status,
    revision: validatedQuest.revision + 1,
    updatedAt: validatedAction.occurredAt,
  };

  switch (validatedAction.type) {
    case 'start':
      return assertValidQuest({ ...base, completion: null });
    case 'complete': {
      const completion: QuestCompletion =
        validatedAction.note === undefined
          ? {
              completedByMemberId: validatedAction.actorMemberId,
              completedAt: validatedAction.occurredAt,
            }
          : {
              completedByMemberId: validatedAction.actorMemberId,
              completedAt: validatedAction.occurredAt,
              note: validatedAction.note.trim(),
            };
      return assertValidQuest({
        ...base,
        completion,
        completionHistory: [...validatedQuest.completionHistory, completion],
        dispute: null,
        disputeResolution: null,
      });
    }
    case 'dispute': {
      const dispute: QuestDispute = {
        disputedByMemberId: validatedAction.actorMemberId,
        disputedAt: validatedAction.occurredAt,
        reason: validatedAction.reason.trim(),
        originalCompletion: validatedQuest.completion as QuestCompletion,
      };
      return assertValidQuest({
        ...base,
        dispute,
        disputeResolution: null,
      });
    }
    case 'resolve-dispute': {
      const disputeResolution: QuestDisputeResolution = {
        resolvedByMemberId: validatedAction.actorMemberId,
        resolvedAt: validatedAction.occurredAt,
        reason: validatedAction.reason.trim(),
        outcome: validatedAction.outcome,
      };
      return assertValidQuest({
        ...base,
        completion:
          validatedAction.outcome === 'upheld-completion'
            ? validatedQuest.completion
            : null,
        disputeResolution,
      });
    }
  }
}
