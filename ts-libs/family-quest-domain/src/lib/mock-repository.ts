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
} from './errors';
import {
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
  SYNTHETIC_REQUESTS,
} from './fixtures';
import {
  assertVerifiedIdentity,
  verifiedIdentityKey,
  type VerifiedIdentity,
} from './identity';
import {
  buildInvitationId,
  buildProgressEventId,
  buildRevisionId,
  parseIdempotencyKey,
  parseInvitationId,
  parseMemberId,
  parseQuestId,
  parseRequestId,
  parseRevisionId,
  type InvitationId,
  type QuestId,
} from './ids';
import {
  assertClaimableInvitation,
  validateCreateInvitationInput,
} from './invitation';
import {
  FAMILY_QUEST_SCHEMA_VERSION,
  type AssetMetadata,
  type Character,
  type FamilyQuestRequest,
  type Invitation,
  type Member,
  type ProgressEvent,
  type Quest,
  type RevisionRecord,
} from './models';
import type {
  ClaimInvitationInput,
  ClaimInvitationResult,
  CreateInvitationInput,
  FamilyQuestRepository,
  RevokeInvitationInput,
} from './repository';
import {
  assertCharacterTargetExists,
  assertQuestTargetExists,
  assertRevertibleRevision,
  requestsMatch,
  validateRequestSubmission,
  type ValidatedRequestSubmission,
} from './request-validation';
import {
  assertEnum,
  assertOptionalText,
  assertRecord,
  assertStableIdText,
  assertText,
  assertValidCharacter,
  assertValidFamilyQuestRequest,
  assertValidInvitation,
  assertValidMember,
  assertValidProgressEvent,
  assertValidQuest,
  assertValidRevisionRecord,
  parseIsoDate,
  parseIsoDateTime,
} from './validation';

export interface SyntheticFamilyQuestRepositoryOptions {
  readonly clock?: Clock;
  readonly members?: readonly Member[];
  readonly characters?: readonly Character[];
  readonly quests?: readonly Quest[];
  readonly revisions?: readonly RevisionRecord[];
  readonly progressEvents?: readonly ProgressEvent[];
  readonly invitations?: readonly Invitation[];
  readonly requests?: readonly FamilyQuestRequest[];
  readonly assets?: readonly AssetMetadata[];
}

export class SyntheticFamilyQuestState {
  clock: Clock;
  members: Member[];
  characters: Character[];
  quests: Quest[];
  revisions: RevisionRecord[];
  progressEvents: ProgressEvent[];
  invitations: Invitation[];
  requests: FamilyQuestRequest[];
  assets: AssetMetadata[];

  constructor(options: SyntheticFamilyQuestRepositoryOptions = {}) {
    this.clock = options.clock ?? createDeterministicClock();
    this.members = [...(options.members ?? SYNTHETIC_MEMBERS)];
    this.characters = [...(options.characters ?? SYNTHETIC_CHARACTERS)];
    this.quests = [...(options.quests ?? SYNTHETIC_FAMILY_QUESTS)];
    this.revisions = [...(options.revisions ?? SYNTHETIC_QUEST_REVISIONS)];
    this.progressEvents = [
      ...(options.progressEvents ?? SYNTHETIC_PROGRESS_EVENTS),
    ];
    this.invitations = [...(options.invitations ?? SYNTHETIC_INVITATIONS)];
    this.requests = [...(options.requests ?? SYNTHETIC_REQUESTS)];
    this.assets = [...(options.assets ?? SYNTHETIC_ASSETS)];
  }
}

export class SyntheticFamilyQuestRepository implements FamilyQuestRepository {
  private readonly state: SyntheticFamilyQuestState;

  constructor(
    source:
      | SyntheticFamilyQuestState
      | SyntheticFamilyQuestRepositoryOptions = {},
  ) {
    this.state =
      source instanceof SyntheticFamilyQuestState
        ? source
        : new SyntheticFamilyQuestState(source);
  }

  async listQuests(actor: AuthenticatedActor): Promise<readonly Quest[]> {
    this.authorize(actor);
    return this.state.quests;
  }

  async getQuest(actor: AuthenticatedActor, questId: QuestId): Promise<Quest> {
    this.authorize(actor);
    return this.findQuest(parseQuestId(questId));
  }

  async listQuestRevisions(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly RevisionRecord[]> {
    this.authorize(actor);
    const id = parseQuestId(questId);
    this.findQuest(id);
    return this.state.revisions.filter(
      (revision) =>
        revision.entityType === 'quest' && revision.entityId === String(id),
    );
  }

  async listProgressEvents(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly ProgressEvent[]> {
    this.authorize(actor);
    const id = parseQuestId(questId);
    this.findQuest(id);
    return this.state.progressEvents.filter((event) => event.questId === id);
  }

  async listMembers(actor: AuthenticatedActor): Promise<readonly Member[]> {
    this.authorize(actor);
    return this.state.members;
  }

  async listCharacters(
    actor: AuthenticatedActor,
  ): Promise<readonly Character[]> {
    this.authorize(actor);
    return this.state.characters;
  }

  async listAssets(
    actor: AuthenticatedActor,
  ): Promise<readonly AssetMetadata[]> {
    this.authorize(actor);
    return this.state.assets;
  }

  async resolveMemberByIdentity(
    identity: VerifiedIdentity,
  ): Promise<Member | null> {
    const validated = assertVerifiedIdentity(identity);
    const matches = this.state.members.filter(
      (member) =>
        member.identityProvider === validated.provider &&
        member.identitySubject === validated.subject,
    );
    return matches.length === 1 ? (matches[0] as Member) : null;
  }

  async listInvitations(
    actor: AuthenticatedActor,
  ): Promise<readonly Invitation[]> {
    const member = this.authorize(actor);
    assertAdmin(member);
    return this.state.invitations;
  }

  async createInvitation(
    actor: AuthenticatedActor,
    input: CreateInvitationInput,
  ): Promise<Invitation> {
    const member = this.authorize(actor);
    assertAdmin(member);
    const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
    const validated = validateCreateInvitationInput(input);
    const id = buildInvitationId(member.id, String(idempotencyKey));
    const existing = this.findInvitationById(id);
    if (existing !== undefined) {
      if (
        existing.recipientLabel === validated.recipientLabel &&
        existing.recipientIdentityProvider ===
          validated.recipientIdentityProvider &&
        existing.recipientIdentitySubject ===
          validated.recipientIdentitySubject &&
        existing.role === validated.role &&
        existing.expiresAt === validated.expiresAt
      ) {
        return existing;
      }
      throw new IdempotencyConflictError();
    }
    const issuedAt = this.state.clock.now();
    const invitation = assertValidInvitation({
      id,
      ...validated,
      issuedByMemberId: member.id,
      issuedAt,
      status: 'pending',
    });
    this.state.invitations = [...this.state.invitations, invitation];
    return invitation;
  }

  async revokeInvitation(
    actor: AuthenticatedActor,
    input: RevokeInvitationInput,
  ): Promise<Invitation> {
    const member = this.authorize(actor);
    assertAdmin(member);
    const invitationId = parseInvitationId(input.invitationId);
    parseIdempotencyKey(input.idempotencyKey);
    const index = this.state.invitations.findIndex(
      (invitation) => invitation.id === invitationId,
    );
    if (index === -1) {
      throw new NotFoundError('invitation', invitationId);
    }
    const existing = this.state.invitations[index] as Invitation;
    if (existing.status === 'revoked') {
      return existing;
    }
    if (existing.status !== 'pending') {
      throw new AuthorizationError('Invitation is no longer pending.');
    }
    const revoked = assertValidInvitation({
      ...existing,
      status: 'revoked',
      revokedAt: this.state.clock.now(),
    });
    this.state.invitations = this.state.invitations.map((candidate, i) =>
      i === index ? revoked : candidate,
    );
    return revoked;
  }

  async claimInvitation(
    identity: VerifiedIdentity,
    input: ClaimInvitationInput,
  ): Promise<ClaimInvitationResult> {
    const validatedIdentity = assertVerifiedIdentity(identity);
    const invitationId = parseInvitationId(input.invitationId);
    parseIdempotencyKey(input.idempotencyKey);
    const tokenHash = input.tokenHash;
    const memberId = parseMemberId(input.memberId);
    const displayName = assertText(
      input.displayName,
      'member.displayName',
      1,
      80,
    );
    const invitation = this.findInvitationById(invitationId);
    if (invitation === undefined) {
      throw new NotFoundError('invitation', invitationId);
    }
    if (invitation.status === 'accepted') {
      if (
        invitation.acceptedByMemberId === memberId &&
        invitation.recipientIdentityProvider === validatedIdentity.provider &&
        invitation.recipientIdentitySubject === validatedIdentity.subject
      ) {
        const existingMember = this.state.members.find(
          (candidate) => candidate.id === memberId,
        );
        if (existingMember !== undefined) {
          return { invitation, member: existingMember };
        }
      }
      throw new AuthorizationError('Invitation has already been accepted.');
    }
    const acceptedAt = this.state.clock.now();
    assertClaimableInvitation(
      invitation,
      validatedIdentity,
      tokenHash,
      acceptedAt,
    );
    if (this.state.members.some((candidate) => candidate.id === memberId)) {
      throw new DomainValidationError('memberId already exists.', {
        field: 'memberId',
      });
    }
    const bindingKey = verifiedIdentityKey(validatedIdentity);
    if (
      this.state.members.some(
        (candidate) =>
          candidate.identityProvider !== undefined &&
          candidate.identitySubject !== undefined &&
          verifiedIdentityKey({
            provider: candidate.identityProvider,
            subject: candidate.identitySubject,
          }) === bindingKey,
      )
    ) {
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
      identityProvider: validatedIdentity.provider,
      identitySubject: validatedIdentity.subject,
    });
    const accepted = assertValidInvitation({
      ...invitation,
      status: 'accepted',
      acceptedByMemberId: memberId,
      claimedAt: acceptedAt,
    });
    this.state.members = [...this.state.members, member];
    this.state.invitations = this.state.invitations.map((candidate) =>
      candidate.id === invitationId ? accepted : candidate,
    );
    return { invitation: accepted, member };
  }

  async submitRequest(
    actor: AuthenticatedActor,
    input: unknown,
  ): Promise<FamilyQuestRequest> {
    const member = this.authorize(actor);
    const submission = validateRequestSubmission(actor, input);
    const existing = this.findRequestById(submission.id);
    if (existing !== undefined) {
      if (requestsMatch(existing, submission, member.id)) {
        return existing;
      }
      throw new IdempotencyConflictError();
    }
    this.validateRequestTarget(member, submission);
    const requestedAt = this.state.clock.now();
    const request = assertValidFamilyQuestRequest({
      id: submission.id,
      type: submission.type,
      payload: submission.payload,
      requesterId: member.id,
      requestedAt,
      status: 'pending',
      resultReferences: null,
      updatedAt: requestedAt,
      revision: 1,
      idempotencyKey: String(submission.idempotencyKey),
      ...(submission.targetEntityId === undefined
        ? {}
        : { targetEntityId: submission.targetEntityId }),
      ...(submission.targetVersion === undefined
        ? {}
        : { targetVersion: submission.targetVersion }),
    });
    this.state.requests = [...this.state.requests, request];
    return request;
  }

  async listRequests(
    actor: AuthenticatedActor,
  ): Promise<readonly FamilyQuestRequest[]> {
    this.authorize(actor);
    return this.state.requests;
  }

  private authorize(actor: AuthenticatedActor): Member {
    return assertActiveMember(this.state.members, actor);
  }

  private findQuest(questId: QuestId): Quest {
    const quest = this.state.quests.find(
      (candidate) => candidate.id === questId,
    );
    if (quest === undefined) {
      throw new NotFoundError('quest', questId);
    }
    return quest;
  }

  private findInvitationById(id: InvitationId): Invitation | undefined {
    return this.state.invitations.find((candidate) => candidate.id === id);
  }

  private findRequestById(id: string): FamilyQuestRequest | undefined {
    return this.state.requests.find((candidate) => candidate.id === id);
  }

  private validateRequestTarget(
    member: Member,
    submission: ValidatedRequestSubmission,
  ): void {
    const target = submission.targetEntityId;
    if (submission.type === 'quest.create') {
      return;
    }
    if (target === undefined) {
      throw new DomainValidationError('Request target is required.', {
        field: 'request.targetEntityId',
      });
    }
    switch (submission.type) {
      case 'profile.edit':
        if (target !== member.id) {
          throw new AuthorizationError(
            'Members can only update their own profile.',
          );
        }
        if (!this.state.members.some((candidate) => candidate.id === target)) {
          throw new NotFoundError('member', target);
        }
        return;
      case 'content.edit': {
        const entityType = submission.payload['entityType'];
        if (entityType === 'quest') {
          assertQuestTargetExists(
            this.state.quests.map((quest) => quest.id),
            target,
          );
        } else {
          assertCharacterTargetExists(
            this.state.characters.map((character) => character.id),
            target,
          );
        }
        return;
      }
      case 'content.revert':
        assertQuestTargetExists(
          this.state.quests.map((quest) => quest.id),
          target,
        );
        assertRevertibleRevision(
          this.state.revisions,
          target,
          String(submission.payload['revisionId']),
        );
        return;
      default:
        assertQuestTargetExists(
          this.state.quests.map((quest) => quest.id),
          target,
        );
    }
  }
}

function questFromCreatePayload(
  request: FamilyQuestRequest,
  processedAt: string,
): Quest {
  const payload = assertRecord(request.payload, 'request.payload');
  return assertValidQuest({
    id: parseQuestId(`quest-${String(request.id).slice('request-'.length)}`),
    title: payload['title'],
    description: payload['description'],
    objective: payload['objective'],
    dueDate: payload['dueDate'],
    reward: payload['reward'],
    sourceBlockId: payload['sourceBlockId'],
    sourceNote: payload['sourceNote'],
    status: 'open',
    revision: 1,
    updatedAt: parseIsoDateTime(processedAt, 'request.processedAt'),
  });
}

function applyEditValue(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (key === 'memberId') {
    target[key] = value === null || value === '' ? null : parseMemberId(value);
    return;
  }
  if (value === null || value === '') {
    target[key] = undefined;
    return;
  }
  if (key === 'dueDate') {
    target[key] = parseIsoDate(value, 'request.payload.changes.dueDate');
    return;
  }
  if (key === 'class') {
    target['characterClass'] = value;
    return;
  }
  target[key] = value;
}

function trackProgressTransition(
  previous: Quest,
  next: Quest,
  request: FamilyQuestRequest,
  processedAt: string,
): ProgressEvent | null {
  const transitions: Readonly<
    Record<string, { readonly from: string; readonly to: string }>
  > = {
    started: { from: 'open', to: 'in-progress' },
    completed: { from: 'in-progress', to: 'completed' },
    disputed: { from: 'completed', to: 'disputed' },
    'dispute-resolved': { from: 'disputed', to: 'completed' },
    reopened: { from: 'disputed', to: 'open' },
  };
  const entry = Object.entries(transitions).find(
    ([, transition]) =>
      transition.from === previous.status && transition.to === next.status,
  );
  if (entry === undefined) {
    return null;
  }
  const payload = request.payload;
  const note =
    typeof payload['note'] === 'string' ? payload['note'].trim() : undefined;
  const reason =
    typeof payload['reason'] === 'string'
      ? payload['reason'].trim()
      : undefined;
  return assertValidProgressEvent({
    id: buildProgressEventId(next.id, next.revision),
    questId: next.id,
    revision: next.revision,
    type: entry[0],
    actorMemberId: request.requesterId,
    occurredAt: parseIsoDateTime(processedAt, 'request.processedAt'),
    previousStatus: previous.status,
    newStatus: next.status,
    ...(note === undefined || note === '' ? {} : { note }),
    ...(reason === undefined || reason === '' ? {} : { reason }),
  });
}

function revisionFor(
  entityType: string,
  entityId: string,
  request: FamilyQuestRequest,
  processedAt: string,
  operation: string,
  newVersion: number,
  snapshot: Record<string, unknown> | null,
  previousVersion?: number,
  id = buildRevisionId(parseQuestId(entityId), newVersion),
): RevisionRecord {
  return assertValidRevisionRecord({
    id:
      entityType === 'quest'
        ? id
        : `revision-${entityType}-${String(request.id).slice('request-'.length)}-${newVersion}`,
    entityType,
    entityId,
    actorId: request.requesterId,
    occurredAt: parseIsoDateTime(processedAt, 'request.processedAt'),
    operation,
    ...(previousVersion === undefined ? {} : { previousVersion }),
    newVersion,
    schemaVersion: FAMILY_QUEST_SCHEMA_VERSION,
    snapshot,
  });
}

export class SyntheticFamilyQuestProcessor {
  constructor(private readonly state: SyntheticFamilyQuestState) {}

  processRequest(requestId: string, processorId: string): FamilyQuestRequest {
    const parsedId = parseRequestId(requestId);
    const validatedProcessor = assertText(
      processorId,
      'request.processorId',
      1,
      200,
    );
    const index = this.state.requests.findIndex(
      (request) => request.id === parsedId,
    );
    if (index === -1) {
      throw new NotFoundError('request', parsedId);
    }
    const request = this.state.requests[index] as FamilyQuestRequest;
    if (request.status !== 'pending') {
      return request;
    }
    const processedAt = this.state.clock.now();
    try {
      const result = this.apply(request, processedAt);
      const completed = assertValidFamilyQuestRequest({
        ...request,
        status: 'completed',
        processorId: validatedProcessor,
        processedAt,
        updatedAt: processedAt,
        revision: (request.revision ?? 0) + 1,
        resultReferences: result.references,
      });
      this.replaceRequest(index, completed);
      return completed;
    } catch (error) {
      const safeMessage =
        error instanceof DomainValidationError ||
        error instanceof AuthorizationError ||
        error instanceof NotFoundError
          ? error.message
          : 'Request could not be processed.';
      const failed = assertValidFamilyQuestRequest({
        ...request,
        status: 'failed',
        processorId: validatedProcessor,
        processedAt,
        updatedAt: processedAt,
        revision: (request.revision ?? 0) + 1,
        errorSummary: safeMessage,
      });
      this.replaceRequest(index, failed);
      return failed;
    }
  }

  private replaceRequest(index: number, next: FamilyQuestRequest): void {
    this.state.requests = this.state.requests.map(
      (candidate, candidateIndex) =>
        candidateIndex === index ? next : candidate,
    );
  }

  private apply(
    request: FamilyQuestRequest,
    processedAt: string,
  ): { readonly references: readonly Record<string, unknown>[] } {
    const target = request.targetEntityId;
    switch (request.type) {
      case 'quest.create': {
        const quest = questFromCreatePayload(request, processedAt);
        if (this.state.quests.some((candidate) => candidate.id === quest.id)) {
          throw new DomainValidationError('Quest already exists.', {
            field: 'request.id',
          });
        }
        this.state.quests = [...this.state.quests, quest];
        this.state.revisions = [
          ...this.state.revisions,
          revisionFor(
            'quest',
            quest.id,
            request,
            processedAt,
            'created',
            1,
            { ...quest },
            undefined,
            buildRevisionId(quest.id, 1),
          ),
        ];
        return {
          references: [
            { entityType: 'quest', entityId: quest.id, revision: 1 },
          ],
        };
      }
      case 'content.edit':
        return this.applyContentEdit(request, processedAt);
      case 'content.revert':
        return this.applyRevert(request, processedAt);
      case 'quest.start':
      case 'quest.complete':
      case 'quest.dispute':
      case 'quest.resolve-dispute':
        return this.applyQuestAction(request, processedAt);
      case 'profile.edit':
        return this.applyProfileEdit(request, processedAt, undefined);
      default:
        throw new DomainValidationError('Unsupported request type.', {
          field: 'request.type',
        });
    }
  }

  private applyProfileEdit(
    request: FamilyQuestRequest,
    processedAt: string,
    _unused: undefined,
  ): { readonly references: readonly Record<string, unknown>[] } {
    const target = request.targetEntityId as string;
    const member = this.state.members.find(
      (candidate) => candidate.id === target,
    );
    if (member === undefined) {
      throw new NotFoundError('member', target);
    }
    const payload = request.payload;
    const displayName = assertText(
      payload['displayName'],
      'request.payload.displayName',
      1,
      80,
    );
    const updatedMember = assertValidMember({
      ...member,
      displayName,
      updatedAt: parseIsoDateTime(processedAt, 'request.processedAt'),
    });
    const title = assertOptionalText(
      payload['title'],
      'request.payload.title',
      60,
    );
    let character: Character | undefined;
    let updatedCharacter: Character | undefined;
    if (title !== undefined) {
      character = this.state.characters.find(
        (candidate) => candidate.memberId === member.id,
      );
      if (character === undefined) {
        throw new DomainValidationError(
          'Target member has no linked character for title.',
          { field: 'request.payload.title' },
        );
      }
      updatedCharacter = assertValidCharacter({
        ...character,
        title,
        revision: (character.revision ?? 0) + 1,
        updatedAt: parseIsoDateTime(processedAt, 'request.processedAt'),
      });
    }
    this.state.members = this.state.members.map((candidate) =>
      candidate.id === member.id ? updatedMember : candidate,
    );
    if (updatedCharacter !== undefined && character !== undefined) {
      this.state.characters = this.state.characters.map((candidate) =>
        candidate.id === character?.id ? updatedCharacter : candidate,
      );
    }
    const version = updatedCharacter?.revision ?? 1;
    const revision = assertValidRevisionRecord({
      id: parseRevisionId(
        `revision-profile-${String(request.id).slice('request-'.length)}-${version}`,
      ),
      entityType: 'member',
      entityId: String(member.id),
      actorId: request.requesterId,
      occurredAt: parseIsoDateTime(processedAt, 'request.processedAt'),
      operation: 'edited',
      newVersion: version,
      schemaVersion: FAMILY_QUEST_SCHEMA_VERSION,
      snapshot: {
        member: updatedMember,
        ...(updatedCharacter === undefined
          ? {}
          : { character: updatedCharacter }),
      },
    });
    this.state.revisions = [...this.state.revisions, revision];
    return {
      references: [
        { entityType: 'member', entityId: member.id },
        ...(updatedCharacter === undefined
          ? []
          : [{ entityType: 'character', entityId: updatedCharacter.id }]),
      ],
    };
  }

  private applyContentEdit(
    request: FamilyQuestRequest,
    processedAt: string,
  ): { readonly references: readonly Record<string, unknown>[] } {
    const payload = assertRecord(request.payload, 'request.payload');
    const entityType = assertEnum(
      payload['entityType'],
      ['quest', 'character'] as const,
      'request.payload.entityType',
    );
    const changes = assertRecord(payload['changes'], 'request.payload.changes');
    const target = request.targetEntityId as string;
    if (entityType === 'quest') {
      const quest = this.findQuestForTarget(target);
      this.assertCurrentVersion(quest.revision, request.targetVersion);
      const next = { ...quest } as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(changes)) {
        applyEditValue(next, key, value);
      }
      const updated = assertValidQuest({
        ...next,
        id: quest.id,
        revision: quest.revision + 1,
        updatedAt: parseIsoDateTime(processedAt, 'request.processedAt'),
      });
      this.state.quests = this.state.quests.map((candidate) =>
        candidate.id === quest.id ? updated : candidate,
      );
      this.state.revisions = [
        ...this.state.revisions,
        revisionFor(
          'quest',
          updated.id,
          request,
          processedAt,
          'edited',
          updated.revision,
          { ...updated },
          quest.revision,
        ),
      ];
      return {
        references: [
          {
            entityType: 'quest',
            entityId: updated.id,
            revision: updated.revision,
          },
        ],
      };
    }
    const character = this.state.characters.find(
      (candidate) => candidate.id === target,
    );
    if (character === undefined) {
      throw new NotFoundError('character', target);
    }
    this.assertCurrentVersion(character.revision ?? 1, request.targetVersion);
    const next = { ...character } as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(changes)) {
      applyEditValue(next, key, value);
    }
    const updated = assertValidCharacter({
      ...next,
      id: character.id,
      revision: (character.revision ?? 1) + 1,
      updatedAt: parseIsoDateTime(processedAt, 'request.processedAt'),
    });
    this.state.characters = this.state.characters.map((candidate) =>
      candidate.id === character.id ? updated : candidate,
    );
    const revision = assertValidRevisionRecord({
      id: parseRevisionId(
        `revision-character-${String(request.id).slice('request-'.length)}-${updated.revision}`,
      ),
      entityType: 'character',
      entityId: character.id,
      actorId: request.requesterId,
      occurredAt: parseIsoDateTime(processedAt, 'request.processedAt'),
      operation: 'edited',
      previousVersion: character.revision,
      newVersion: updated.revision as number,
      schemaVersion: FAMILY_QUEST_SCHEMA_VERSION,
      snapshot: { ...updated },
    });
    this.state.revisions = [...this.state.revisions, revision];
    return {
      references: [
        {
          entityType: 'character',
          entityId: updated.id,
          revision: updated.revision,
        },
      ],
    };
  }

  private applyRevert(
    request: FamilyQuestRequest,
    processedAt: string,
  ): { readonly references: readonly Record<string, unknown>[] } {
    const target = request.targetEntityId as string;
    const quest = this.findQuestForTarget(target);
    this.assertCurrentVersion(quest.revision, request.targetVersion);
    const payload = request.payload;
    const revisionId = parseRevisionId(payload['revisionId']);
    assertRevertibleRevision(this.state.revisions, target, String(revisionId));
    const revision = this.state.revisions.find(
      (candidate) => candidate.id === revisionId,
    ) as RevisionRecord;
    const snapshot = assertValidQuest(revision.snapshot);
    const restored = assertValidQuest({
      ...snapshot,
      id: quest.id,
      revision: quest.revision + 1,
      updatedAt: parseIsoDateTime(processedAt, 'request.processedAt'),
    });
    this.state.quests = this.state.quests.map((candidate) =>
      candidate.id === quest.id ? restored : candidate,
    );
    const revertRevision = revisionFor(
      'quest',
      restored.id,
      request,
      processedAt,
      'reverted',
      restored.revision,
      { ...restored },
      quest.revision,
    );
    const progress = trackProgressTransition(
      quest,
      restored,
      request,
      processedAt,
    );
    this.state.revisions = [...this.state.revisions, revertRevision];
    if (progress !== null) {
      this.state.progressEvents = [...this.state.progressEvents, progress];
    }
    return {
      references: [
        {
          entityType: 'quest',
          entityId: restored.id,
          revision: restored.revision,
          revertedFrom: revisionId,
        },
      ],
    };
  }

  private applyQuestAction(
    request: FamilyQuestRequest,
    processedAt: string,
  ): { readonly references: readonly Record<string, unknown>[] } {
    const target = request.targetEntityId as string;
    const quest = this.findQuestForTarget(target);
    this.assertCurrentVersion(quest.revision, request.targetVersion);
    const actionByType: Readonly<
      Record<
        string,
        {
          readonly action: string;
          readonly from: readonly string[];
          readonly next: (outcome: string | undefined) => string;
          readonly resultType: string;
        }
      >
    > = {
      'quest.start': {
        action: 'start',
        from: ['open'],
        next: () => 'in-progress',
        resultType: 'started',
      },
      'quest.complete': {
        action: 'complete',
        from: ['in-progress'],
        next: () => 'completed',
        resultType: 'completed',
      },
      'quest.dispute': {
        action: 'dispute',
        from: ['completed'],
        next: () => 'disputed',
        resultType: 'disputed',
      },
      'quest.resolve-dispute': {
        action: 'resolve-dispute',
        from: ['disputed'],
        next: (outcome) =>
          outcome === 'upheld-completion' ? 'completed' : 'open',
        resultType: 'dispute-resolved',
      },
    };
    const definition = actionByType[request.type];
    if (definition === undefined) {
      throw new DomainValidationError('Unsupported request type.', {
        field: 'request.type',
      });
    }
    if (!definition.from.includes(quest.status)) {
      throw new DomainValidationError(
        `Cannot apply '${definition.action}' to a quest in '${quest.status}' status.`,
        { field: 'quest.status' },
      );
    }
    const outcome =
      request.type === 'quest.resolve-dispute'
        ? String(request.payload['outcome'])
        : undefined;
    const nextStatus = assertEnum(
      definition.next(outcome),
      ['open', 'in-progress', 'completed', 'disputed'] as const,
      'quest.status',
    );
    const base = {
      ...quest,
      status: nextStatus,
      revision: quest.revision + 1,
      updatedAt: parseIsoDateTime(processedAt, 'request.processedAt'),
    };
    let updated: Quest;
    if (nextStatus === 'completed') {
      updated = assertValidQuest({
        ...base,
        ...(quest.status === 'disputed' &&
        outcome === 'upheld-completion' &&
        quest.completedDate !== undefined
          ? {
              completedDate: quest.completedDate,
              completedByMemberId: quest.completedByMemberId,
            }
          : {
              completedDate: parseIsoDate(
                processedAt.slice(0, 10),
                'quest.completedDate',
              ),
              completedByMemberId: request.requesterId,
            }),
      });
    } else if (nextStatus === 'disputed') {
      updated = assertValidQuest({ ...base });
    } else if (nextStatus === 'open') {
      updated = assertValidQuest({
        ...base,
        completedDate: undefined,
        completedByMemberId: undefined,
      });
    } else {
      updated = assertValidQuest({ ...base });
    }
    this.state.quests = this.state.quests.map((candidate) =>
      candidate.id === quest.id ? updated : candidate,
    );
    const progress = assertValidProgressEvent({
      id: buildProgressEventId(updated.id, updated.revision),
      questId: updated.id,
      revision: updated.revision,
      type: definition.resultType,
      actorMemberId: request.requesterId,
      occurredAt: parseIsoDateTime(processedAt, 'request.processedAt'),
      previousStatus: quest.status,
      newStatus: updated.status,
      ...(typeof request.payload['note'] === 'string' &&
      request.payload['note'].trim() !== ''
        ? { note: request.payload['note'].trim() }
        : {}),
      ...(typeof request.payload['reason'] === 'string' &&
      request.payload['reason'].trim() !== ''
        ? { reason: request.payload['reason'].trim() }
        : {}),
    });
    this.state.progressEvents = [...this.state.progressEvents, progress];
    this.state.revisions = [
      ...this.state.revisions,
      revisionFor(
        'quest',
        updated.id,
        request,
        processedAt,
        definition.resultType,
        updated.revision,
        { ...updated },
        quest.revision,
      ),
    ];
    return {
      references: [
        {
          entityType: 'quest',
          entityId: updated.id,
          revision: updated.revision,
        },
      ],
    };
  }

  private findQuestForTarget(target: string): Quest {
    const quest = this.state.quests.find(
      (candidate) => candidate.id === target,
    );
    if (quest === undefined) {
      throw new NotFoundError('quest', target);
    }
    return quest;
  }

  private assertCurrentVersion(
    currentRevision: number,
    targetVersion: number | undefined,
  ): void {
    if (targetVersion !== undefined && targetVersion !== currentRevision) {
      throw new DomainValidationError(
        `Stale target revision: expected ${targetVersion}, found ${currentRevision}.`,
        { field: 'request.targetVersion' },
      );
    }
  }
}

export interface SyntheticFamilyQuestEnvironment {
  readonly state: SyntheticFamilyQuestState;
  readonly repository: SyntheticFamilyQuestRepository;
  readonly processor: SyntheticFamilyQuestProcessor;
}

export function createSyntheticFamilyQuestEnvironment(
  options: SyntheticFamilyQuestRepositoryOptions = {},
): SyntheticFamilyQuestEnvironment {
  const state = new SyntheticFamilyQuestState(options);
  return {
    state,
    repository: new SyntheticFamilyQuestRepository(state),
    processor: new SyntheticFamilyQuestProcessor(state),
  };
}

export function assertKnownSyntheticActor(
  memberId: string,
): AuthenticatedActor {
  const parsed = parseMemberId(memberId);
  return { memberId: parsed };
}

export { assertStableIdText, AuthenticationError };
