import {
  buildProgressEventId,
  buildRevisionId,
  parseMemberId,
  type MemberId,
} from './ids';
import {
  FAMILY_QUEST_SCHEMA_VERSION,
  type IsoDateTime,
  type ProgressEventType,
  type Quest,
  type QuestAction,
  type QuestTransitionRequest,
} from './models';
import type { QuestMutationResult } from './repository';
import { applyQuestTransition } from './transitions';
import {
  assertValidProgressEvent,
  assertValidQuestRevision,
  assertValidQuestTransitionRequest,
  parseIsoDateTime,
} from './validation';

export function normalizeQuestTransitionRequest(
  transition: QuestTransitionRequest,
): Record<string, unknown> {
  switch (transition.type) {
    case 'start':
      return { type: 'start' };
    case 'complete':
      return { type: 'complete', note: transition.note ?? null };
    case 'dispute':
      return { type: 'dispute', reason: transition.reason };
    case 'resolve-dispute':
      return {
        type: 'resolve-dispute',
        reason: transition.reason,
        outcome: transition.outcome,
      };
  }
}

function toQuestAction(
  transition: QuestTransitionRequest,
  actorMemberId: MemberId,
  occurredAt: IsoDateTime,
): QuestAction {
  switch (transition.type) {
    case 'start':
      return { type: 'start', actorMemberId, occurredAt };
    case 'complete':
      return transition.note === undefined
        ? { type: 'complete', actorMemberId, occurredAt }
        : {
            type: 'complete',
            actorMemberId,
            occurredAt,
            note: transition.note,
          };
    case 'dispute':
      return {
        type: 'dispute',
        actorMemberId,
        occurredAt,
        reason: transition.reason,
      };
    case 'resolve-dispute':
      return {
        type: 'resolve-dispute',
        actorMemberId,
        occurredAt,
        reason: transition.reason,
        outcome: transition.outcome,
      };
  }
}

function toProgressEventType(action: QuestAction): ProgressEventType {
  switch (action.type) {
    case 'start':
      return 'started';
    case 'complete':
      return 'completed';
    case 'dispute':
      return 'disputed';
    case 'resolve-dispute':
      return action.outcome === 'upheld-completion'
        ? 'dispute-resolved'
        : 'reopened';
  }
}

function progressNote(action: QuestAction): string | undefined {
  return action.type === 'complete' ? action.note?.trim() : undefined;
}

function progressReason(action: QuestAction): string | undefined {
  switch (action.type) {
    case 'dispute':
    case 'resolve-dispute':
      return action.reason.trim();
    case 'start':
    case 'complete':
      return undefined;
  }
}

export interface TransitionQuestMutationInput {
  readonly quest: Quest;
  readonly expectedRevision: number;
  readonly actorMemberId: MemberId;
  readonly occurredAt: IsoDateTime;
  readonly transition: QuestTransitionRequest;
}

export function applyQuestTransitionMutation(
  input: TransitionQuestMutationInput,
): QuestMutationResult {
  const actorMemberId = parseMemberId(input.actorMemberId);
  const occurredAt = parseIsoDateTime(input.occurredAt, 'occurredAt');
  const transition = assertValidQuestTransitionRequest(input.transition);
  const action = toQuestAction(transition, actorMemberId, occurredAt);
  const nextQuest = applyQuestTransition(
    input.quest,
    input.expectedRevision,
    action,
  );
  const eventType = toProgressEventType(action);
  const note = progressNote(action);
  const reason = progressReason(action);
  const eventBase = {
    id: buildProgressEventId(nextQuest.id, nextQuest.revision),
    questId: nextQuest.id,
    revision: nextQuest.revision,
    type: eventType,
    actorMemberId,
    occurredAt,
    previousStatus: input.quest.status,
    newStatus: nextQuest.status,
  };
  const progressEvent = assertValidProgressEvent({
    ...eventBase,
    ...(note === undefined ? {} : { note }),
    ...(reason === undefined ? {} : { reason }),
  });
  const revision = assertValidQuestRevision({
    id: buildRevisionId(nextQuest.id, nextQuest.revision),
    schemaVersion: FAMILY_QUEST_SCHEMA_VERSION,
    questId: nextQuest.id,
    revision: nextQuest.revision,
    action: eventType,
    actorMemberId,
    recordedAt: occurredAt,
    snapshot: nextQuest,
  });
  return { quest: nextQuest, revision, progressEvent };
}
