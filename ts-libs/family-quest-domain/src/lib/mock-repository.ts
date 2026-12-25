import {
  assertActiveMember,
  assertAdmin,
  type AuthenticatedActor,
} from './authorization';
import { createDeterministicClock, type Clock } from './clock';
import {
  IdempotencyConflictError,
  NotFoundError,
  RevisionConflictError,
} from './errors';
import {
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
} from './fixtures';
import {
  parseIdempotencyKey,
  parseInvitationId,
  parseProgressEventId,
  parseQuestId,
  parseRevisionId,
  type IdempotencyKey,
  type QuestId,
} from './ids';
import {
  FAMILY_QUEST_SCHEMA_VERSION,
  MEMBER_ROLES,
  type Invitation,
  type ProgressEvent,
  type ProgressEventType,
  type Quest,
  type QuestAction,
  type QuestRevision,
  type QuestTransitionRequest,
} from './models';
import type {
  CreateInvitationInput,
  FamilyQuestRepository,
  QuestMutationResult,
  TransitionQuestInput,
} from './repository';
import { applyQuestTransition } from './transitions';
import {
  assertEnum,
  assertPositiveInteger,
  assertSha256Hex,
  assertText,
  assertValidInvitation,
  assertValidProgressEvent,
  assertValidQuestRevision,
  assertValidQuestTransitionRequest,
  parseIsoDateTime,
} from './validation';

export interface SyntheticFamilyQuestRepositoryOptions {
  readonly clock?: Clock;
}

interface IdempotencyRecord {
  readonly fingerprint: string;
  readonly result: unknown;
}

function normalizeTransition(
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
  actorMemberId: QuestAction['actorMemberId'],
  occurredAt: QuestAction['occurredAt'],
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
  switch (action.type) {
    case 'complete':
      return action.note?.trim();
    case 'dispute':
    case 'resolve-dispute':
      return action.reason.trim();
    case 'start':
      return undefined;
  }
}

export class SyntheticFamilyQuestRepository implements FamilyQuestRepository {
  private readonly clock: Clock;
  private quests: readonly Quest[] = [...SYNTHETIC_FAMILY_QUESTS];
  private revisions = new Map<QuestId, readonly QuestRevision[]>(
    SYNTHETIC_FAMILY_QUESTS.map((quest) => [
      quest.id,
      SYNTHETIC_QUEST_REVISIONS.filter(
        (revision) => revision.questId === quest.id,
      ),
    ]),
  );
  private progressEvents = new Map<QuestId, readonly ProgressEvent[]>(
    SYNTHETIC_FAMILY_QUESTS.map((quest) => [
      quest.id,
      SYNTHETIC_PROGRESS_EVENTS.filter((event) => event.questId === quest.id),
    ]),
  );
  private invitations: readonly Invitation[] = [...SYNTHETIC_INVITATIONS];
  private readonly idempotencyRecords = new Map<
    IdempotencyKey,
    IdempotencyRecord
  >();
  private nextInvitationSequence = SYNTHETIC_INVITATIONS.length + 1;

  constructor(options: SyntheticFamilyQuestRepositoryOptions = {}) {
    this.clock = options.clock ?? createDeterministicClock();
  }

  async listQuests(actor: AuthenticatedActor): Promise<readonly Quest[]> {
    assertActiveMember(SYNTHETIC_MEMBERS, actor);
    return this.quests;
  }

  async getQuest(actor: AuthenticatedActor, questId: QuestId): Promise<Quest> {
    assertActiveMember(SYNTHETIC_MEMBERS, actor);
    return this.findQuest(parseQuestId(questId));
  }

  async listQuestRevisions(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly QuestRevision[]> {
    assertActiveMember(SYNTHETIC_MEMBERS, actor);
    const id = parseQuestId(questId);
    this.findQuest(id);
    return this.revisions.get(id) as readonly QuestRevision[];
  }

  async listProgressEvents(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly ProgressEvent[]> {
    assertActiveMember(SYNTHETIC_MEMBERS, actor);
    const id = parseQuestId(questId);
    this.findQuest(id);
    return this.progressEvents.get(id) as readonly ProgressEvent[];
  }

  async listMembers(actor: AuthenticatedActor) {
    assertActiveMember(SYNTHETIC_MEMBERS, actor);
    return SYNTHETIC_MEMBERS;
  }

  async listCharacters(actor: AuthenticatedActor) {
    assertActiveMember(SYNTHETIC_MEMBERS, actor);
    return SYNTHETIC_CHARACTERS;
  }

  async listInvitations(
    actor: AuthenticatedActor,
  ): Promise<readonly Invitation[]> {
    const member = assertActiveMember(SYNTHETIC_MEMBERS, actor);
    assertAdmin(member);
    return this.invitations;
  }

  async listAssets(actor: AuthenticatedActor) {
    assertActiveMember(SYNTHETIC_MEMBERS, actor);
    return SYNTHETIC_ASSETS;
  }

  async createInvitation(
    actor: AuthenticatedActor,
    input: CreateInvitationInput,
  ): Promise<Invitation> {
    const member = assertActiveMember(SYNTHETIC_MEMBERS, actor);
    assertAdmin(member);

    const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
    const recipientLabel = assertText(
      input.recipientLabel,
      'invitation.recipientLabel',
      1,
      80,
    );
    const role = assertEnum(input.role, MEMBER_ROLES, 'invitation.role');
    const tokenHash = assertSha256Hex(input.tokenHash, 'invitation.tokenHash');
    const expiresAt = parseIsoDateTime(input.expiresAt, 'invitation.expiresAt');
    const fingerprint = JSON.stringify({
      operation: 'createInvitation',
      actorMemberId: member.id,
      recipientLabel,
      role,
      tokenHash,
      expiresAt,
    });

    return this.executeIdempotent(idempotencyKey, fingerprint, () => {
      const issuedAt = this.clock.now();
      const invitation = assertValidInvitation({
        id: parseInvitationId(
          `invitation-synthetic-${this.nextInvitationSequence}`,
        ),
        recipientLabel,
        role,
        tokenHash,
        issuedByMemberId: member.id,
        issuedAt,
        expiresAt,
        status: 'pending',
      });
      this.nextInvitationSequence += 1;
      this.invitations = [...this.invitations, invitation];
      return invitation;
    });
  }

  async transitionQuest(
    actor: AuthenticatedActor,
    input: TransitionQuestInput,
  ): Promise<QuestMutationResult> {
    const member = assertActiveMember(SYNTHETIC_MEMBERS, actor);
    const questId = parseQuestId(input.questId);
    const expectedRevision = assertPositiveInteger(
      input.expectedRevision,
      'expectedRevision',
    );
    const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
    const transition = assertValidQuestTransitionRequest(input.transition);
    const fingerprint = JSON.stringify({
      operation: 'transitionQuest',
      actorMemberId: member.id,
      questId,
      expectedRevision,
      transition: normalizeTransition(transition),
    });

    return this.executeIdempotent(idempotencyKey, fingerprint, () => {
      const quest = this.findQuest(questId);
      if (quest.revision !== expectedRevision) {
        throw new RevisionConflictError(
          quest.id,
          expectedRevision,
          quest.revision,
        );
      }

      const occurredAt = this.clock.now();
      const action = toQuestAction(transition, member.id, occurredAt);
      const nextQuest = applyQuestTransition(quest, expectedRevision, action);
      const eventType = toProgressEventType(action);
      const note = progressNote(action);
      const eventBase = {
        id: parseProgressEventId(
          `progress-${nextQuest.id}-${nextQuest.revision}`,
        ),
        questId,
        revision: nextQuest.revision,
        type: eventType,
        actorMemberId: member.id,
        occurredAt,
      };
      const progressEvent = assertValidProgressEvent(
        note === undefined ? eventBase : { ...eventBase, note },
      );
      const revision = assertValidQuestRevision({
        id: parseRevisionId(`revision-${nextQuest.id}-${nextQuest.revision}`),
        schemaVersion: FAMILY_QUEST_SCHEMA_VERSION,
        questId,
        revision: nextQuest.revision,
        action: eventType,
        actorMemberId: member.id,
        recordedAt: occurredAt,
        snapshot: nextQuest,
      });

      this.quests = this.quests.map((candidate) =>
        candidate.id === questId ? nextQuest : candidate,
      );
      this.revisions = new Map(this.revisions).set(questId, [
        ...(this.revisions.get(questId) as readonly QuestRevision[]),
        revision,
      ]);
      this.progressEvents = new Map(this.progressEvents).set(questId, [
        ...(this.progressEvents.get(questId) as readonly ProgressEvent[]),
        progressEvent,
      ]);

      return { quest: nextQuest, revision, progressEvent };
    });
  }

  private findQuest(questId: QuestId): Quest {
    const quest = this.quests.find((candidate) => candidate.id === questId);
    if (quest === undefined) {
      throw new NotFoundError('quest', questId);
    }
    return quest;
  }

  private executeIdempotent<T>(
    key: IdempotencyKey,
    fingerprint: string,
    operation: () => T,
  ): T {
    const existing = this.idempotencyRecords.get(key);
    if (existing !== undefined) {
      if (existing.fingerprint !== fingerprint) {
        throw new IdempotencyConflictError();
      }
      return existing.result as T;
    }

    const result = operation();
    this.idempotencyRecords.set(key, { fingerprint, result });
    return result;
  }
}
