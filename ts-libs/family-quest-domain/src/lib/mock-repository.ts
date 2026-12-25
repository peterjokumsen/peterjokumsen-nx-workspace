import {
  assertActiveMember,
  assertAdmin,
  type AuthenticatedActor,
} from './authorization';
import { createDeterministicClock, type Clock } from './clock';
import {
  AuthenticationError,
  AuthorizationError,
  DomainValidationError,
  IdempotencyConflictError,
  NotFoundError,
  RevisionConflictError,
} from './errors';
import {
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
} from './fixtures';
import {
  assertVerifiedIdentity,
  verifiedIdentityKey,
  type VerifiedIdentity,
} from './identity';
import {
  parseIdempotencyKey,
  parseInvitationId,
  parseMemberId,
  parseProgressEventId,
  parseQuestId,
  parseRevisionId,
  type IdempotencyKey,
  type MemberId,
  type QuestId,
} from './ids';
import {
  FAMILY_QUEST_SCHEMA_VERSION,
  IDENTITY_PROVIDERS,
  MEMBER_ROLES,
  type Invitation,
  type Member,
  type ProgressEvent,
  type ProgressEventType,
  type Quest,
  type QuestAction,
  type QuestRevision,
  type QuestTransitionRequest,
} from './models';
import type {
  ClaimInvitationInput,
  ClaimInvitationResult,
  CreateInvitationInput,
  FamilyQuestRepository,
  QuestMutationResult,
  RevokeInvitationInput,
  TransitionQuestInput,
} from './repository';
import { applyQuestTransition } from './transitions';
import {
  assertEnum,
  assertPositiveInteger,
  assertSha256Hex,
  assertText,
  assertValidInvitation,
  assertValidMember,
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
  private members: readonly Member[] = [...SYNTHETIC_MEMBERS];
  private readonly identityBindings = new Map<string, MemberId>(
    SYNTHETIC_IDENTITIES.map((entry) => [
      `${entry.provider}:${entry.subject}`,
      entry.memberId,
    ]),
  );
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
    assertActiveMember(this.members, actor);
    return this.quests;
  }

  async getQuest(actor: AuthenticatedActor, questId: QuestId): Promise<Quest> {
    assertActiveMember(this.members, actor);
    return this.findQuest(parseQuestId(questId));
  }

  async listQuestRevisions(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly QuestRevision[]> {
    assertActiveMember(this.members, actor);
    const id = parseQuestId(questId);
    this.findQuest(id);
    return this.revisions.get(id) as readonly QuestRevision[];
  }

  async listProgressEvents(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly ProgressEvent[]> {
    assertActiveMember(this.members, actor);
    const id = parseQuestId(questId);
    this.findQuest(id);
    return this.progressEvents.get(id) as readonly ProgressEvent[];
  }

  async listMembers(actor: AuthenticatedActor) {
    assertActiveMember(this.members, actor);
    return this.members;
  }

  async listCharacters(actor: AuthenticatedActor) {
    assertActiveMember(this.members, actor);
    return SYNTHETIC_CHARACTERS;
  }

  async listInvitations(
    actor: AuthenticatedActor,
  ): Promise<readonly Invitation[]> {
    const member = assertActiveMember(this.members, actor);
    assertAdmin(member);
    return this.invitations;
  }

  async listAssets(actor: AuthenticatedActor) {
    assertActiveMember(this.members, actor);
    return SYNTHETIC_ASSETS;
  }

  async createInvitation(
    actor: AuthenticatedActor,
    input: CreateInvitationInput,
  ): Promise<Invitation> {
    const member = assertActiveMember(this.members, actor);
    assertAdmin(member);

    const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
    const recipientLabel = assertText(
      input.recipientLabel,
      'invitation.recipientLabel',
      1,
      80,
    );
    const recipientIdentityProvider = assertEnum(
      input.recipientIdentityProvider,
      IDENTITY_PROVIDERS,
      'invitation.recipientIdentityProvider',
    );
    const recipientIdentitySubject = assertText(
      input.recipientIdentitySubject,
      'invitation.recipientIdentitySubject',
      1,
      160,
    );
    const role = assertEnum(input.role, MEMBER_ROLES, 'invitation.role');
    const tokenHash = assertSha256Hex(input.tokenHash, 'invitation.tokenHash');
    const expiresAt = parseIsoDateTime(input.expiresAt, 'invitation.expiresAt');
    const fingerprint = JSON.stringify({
      operation: 'createInvitation',
      actorMemberId: member.id,
      recipientLabel,
      recipientIdentityProvider,
      recipientIdentitySubject,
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
        recipientIdentityProvider,
        recipientIdentitySubject,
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

  async revokeInvitation(
    actor: AuthenticatedActor,
    input: RevokeInvitationInput,
  ): Promise<Invitation> {
    const member = assertActiveMember(this.members, actor);
    assertAdmin(member);
    const invitationId = parseInvitationId(input.invitationId);
    const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
    const fingerprint = JSON.stringify({
      operation: 'revokeInvitation',
      actorMemberId: member.id,
      invitationId,
    });

    return this.executeIdempotent(idempotencyKey, fingerprint, () => {
      const { index, invitation } = this.findInvitation(invitationId);
      if (invitation.status !== 'pending') {
        throw new AuthorizationError('Invitation is no longer pending.');
      }
      const revoked = assertValidInvitation({
        ...invitation,
        status: 'revoked',
        revokedAt: this.clock.now(),
      });
      this.invitations = this.invitations.map((candidate, candidateIndex) =>
        candidateIndex === index ? revoked : candidate,
      );
      return revoked;
    });
  }

  async claimInvitation(
    identity: VerifiedIdentity,
    input: ClaimInvitationInput,
  ): Promise<ClaimInvitationResult> {
    const validatedIdentity = assertVerifiedIdentity(identity);
    const invitationId = parseInvitationId(input.invitationId);
    const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
    const tokenHash = assertSha256Hex(input.tokenHash, 'invitation.tokenHash');
    const memberId = parseMemberId(input.memberId);
    const displayName = assertText(
      input.displayName,
      'member.displayName',
      1,
      80,
    );
    const fingerprint = JSON.stringify({
      operation: 'claimInvitation',
      identity: validatedIdentity,
      invitationId,
      tokenHash,
      memberId,
      displayName,
    });

    return this.executeIdempotent(idempotencyKey, fingerprint, () => {
      const { index, invitation } = this.findInvitation(invitationId);
      if (invitation.status === 'revoked') {
        throw new AuthorizationError('Invitation has been revoked.');
      }
      if (invitation.status === 'accepted') {
        throw new AuthorizationError('Invitation has already been accepted.');
      }
      if (
        invitation.recipientIdentityProvider !== validatedIdentity.provider ||
        invitation.recipientIdentitySubject !== validatedIdentity.subject
      ) {
        throw new AuthorizationError(
          'Invitation is bound to a different recipient.',
        );
      }
      if (invitation.tokenHash !== tokenHash) {
        throw new AuthenticationError('Invitation token is invalid.');
      }
      const acceptedAt = this.clock.now();
      if (Date.parse(invitation.expiresAt) <= Date.parse(acceptedAt)) {
        throw new AuthenticationError(
          'Invitation token is invalid or expired.',
        );
      }
      if (this.members.some((candidate) => candidate.id === memberId)) {
        throw new DomainValidationError('memberId already exists.', {
          field: 'memberId',
        });
      }
      const bindingKey = verifiedIdentityKey(validatedIdentity);
      if (this.identityBindings.has(bindingKey)) {
        throw new AuthorizationError(
          'A member is already bound to this identity.',
        );
      }
      const member = assertValidMember({
        id: memberId,
        displayName,
        role: invitation.role,
        status: 'active',
        createdAt: acceptedAt,
      });
      const accepted = assertValidInvitation({
        ...invitation,
        status: 'accepted',
        acceptedByMemberId: memberId,
      });
      this.members = [...this.members, member];
      this.identityBindings.set(bindingKey, memberId);
      this.invitations = this.invitations.map((candidate, candidateIndex) =>
        candidateIndex === index ? accepted : candidate,
      );
      return { invitation: accepted, member };
    });
  }

  async resolveMemberByIdentity(
    identity: VerifiedIdentity,
  ): Promise<Member | null> {
    const validatedIdentity = assertVerifiedIdentity(identity);
    const memberId = this.identityBindings.get(
      verifiedIdentityKey(validatedIdentity),
    );
    if (memberId === undefined) {
      return null;
    }
    // Identity bindings only reference members created/present in this store.
    return this.members.find(
      (candidate) => candidate.id === memberId,
    ) as Member;
  }

  async transitionQuest(
    actor: AuthenticatedActor,
    input: TransitionQuestInput,
  ): Promise<QuestMutationResult> {
    const member = assertActiveMember(this.members, actor);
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

  private findInvitation(invitationId: Invitation['id']): {
    readonly index: number;
    readonly invitation: Invitation;
  } {
    const index = this.invitations.findIndex(
      (candidate) => candidate.id === invitationId,
    );
    if (index === -1) {
      throw new NotFoundError('invitation', invitationId);
    }
    return { index, invitation: this.invitations[index] as Invitation };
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
