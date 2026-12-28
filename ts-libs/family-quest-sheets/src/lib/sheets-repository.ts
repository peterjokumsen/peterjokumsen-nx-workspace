import {
  AuthenticationError,
  AuthorizationError,
  DomainValidationError,
  IdempotencyConflictError,
  NotFoundError,
  applyQuestTransitionMutation,
  assertActiveMember,
  assertAdmin,
  assertEnum,
  assertPositiveInteger,
  assertRecord,
  assertSha256Hex,
  assertText,
  assertValidInvitation,
  assertValidMember,
  assertValidQuestTransitionRequest,
  assertVerifiedIdentity,
  createSystemClock,
  normalizeQuestTransitionRequest,
  parseIdempotencyKey,
  parseInvitationId,
  parseIsoDateTime,
  parseMemberId,
  parseQuestId,
  type AssetMetadata,
  type AuthenticatedActor,
  type Character,
  type ClaimInvitationInput,
  type ClaimInvitationResult,
  type Clock,
  type CreateInvitationInput,
  type FamilyQuestRepository,
  type Invitation,
  type Member,
  type ProgressEvent,
  type Quest,
  type QuestMutationResult,
  type QuestRevision,
  type RevokeInvitationInput,
  type TransitionQuestInput,
  type VerifiedIdentity,
} from '@peterjokumsen/family-quest/domain';
import {
  decodeAssetRow,
  decodeCharacterRow,
  decodeEntityRows,
  decodeInvitationRow,
  decodeMemberRow,
  decodeProgressEventRow,
  decodeQuestRevisionRow,
  decodeQuestRow,
  decodeRequestRow,
  encodeEntityTable,
  encodeInvitationRow,
  encodeMemberRow,
  encodeProgressEventRow,
  encodeQuestRevisionRow,
  encodeQuestRow,
  encodeRequestRow,
  type DurableRequestRecord,
  type StoredMember,
} from './rows';
import type { FamilyQuestRuntimeIdentity } from './runtime-verification';
import {
  FAMILY_QUEST_SHEET_NAMES,
  readFamilyQuestSheetTables,
  sheetWriteRange,
  writeFamilyQuestSheetTables,
  type FamilyQuestSheetName,
  type SheetSchemaOperationOptions,
} from './schema';
import type { WriteSerializer } from './serializer';
import type { GoogleSheetsTransport } from './transport';

export interface SheetsFamilyQuestRepositoryOptions {
  readonly transport: GoogleSheetsTransport;
  readonly spreadsheetId: string;
  readonly environment?: 'staging' | 'production';
  readonly clock?: Clock;
  readonly serializer?: WriteSerializer;
}

export type FamilyQuestSheetTables = Partial<
  Record<FamilyQuestSheetName, string[][]>
>;

type PlannedWrites = Readonly<
  Partial<Record<FamilyQuestSheetName, readonly (readonly string[])[]>>
>;

interface DurableOperation<T> {
  readonly currentTables: FamilyQuestSheetTables;
  readonly requests: readonly DurableRequestRecord[];
  readonly requestKey: string;
  readonly actorKey: string;
  readonly idempotencyKey: string;
  readonly operation: string;
  readonly fingerprint: string;
  readonly createResult: () => {
    readonly result: T;
    readonly recordedAt: DurableRequestRecord['createdAt'];
  };
}

function requestActorMember(memberId: Member['id']): string {
  return `member:${memberId}`;
}

function requestActorIdentity(identity: VerifiedIdentity): string {
  return `identity:${identity.provider}:${identity.subject}`;
}

function buildRequestKey(actorKey: string, idempotencyKey: string): string {
  return JSON.stringify({ actorKey, idempotencyKey });
}

function rowsEqual(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function canReplaceRow(
  sheet: FamilyQuestSheetName,
  existingRow: readonly string[],
  plannedRow: readonly string[],
): boolean {
  if (sheet === 'Quests') {
    const existing = decodeQuestRow(existingRow);
    const planned = decodeQuestRow(plannedRow);
    return existing.revision < planned.revision;
  }
  if (sheet === 'Invitations') {
    const existing = decodeInvitationRow(existingRow);
    return existing.status === 'pending';
  }
  return false;
}

function buildPlannedWrites(operation: string, result: unknown): PlannedWrites {
  const resultRecord = assertRecord(result, 'request.result');
  switch (operation) {
    case 'transitionQuest': {
      const mutation = resultRecord as unknown as QuestMutationResult;
      return {
        Quests: [encodeQuestRow(mutation.quest)],
        Revisions: [encodeQuestRevisionRow(mutation.revision)],
        QuestProgress: [encodeProgressEventRow(mutation.progressEvent)],
      };
    }
    case 'createInvitation':
    case 'revokeInvitation': {
      const invitation = resultRecord as unknown as Invitation;
      return { Invitations: [encodeInvitationRow(invitation)] };
    }
    case 'claimInvitation': {
      const claim = resultRecord as unknown as ClaimInvitationResult;
      const identity = assertVerifiedIdentity({
        provider: claim.invitation.recipientIdentityProvider,
        subject: claim.invitation.recipientIdentitySubject,
      });
      return {
        Invitations: [encodeInvitationRow(claim.invitation)],
        Members: [encodeMemberRow({ member: claim.member, identity })],
      };
    }
    default:
      throw new DomainValidationError(
        `Unsupported Family Quest durable request operation: ${operation}`,
        { field: 'request.operation' },
      );
  }
}

export class SheetsFamilyQuestRepository implements FamilyQuestRepository {
  readonly runtimeIdentity?: FamilyQuestRuntimeIdentity;
  private readonly transport: GoogleSheetsTransport;
  private readonly spreadsheetId: string;
  private readonly clock: Clock;
  private readonly serializer?: WriteSerializer;

  constructor(options: SheetsFamilyQuestRepositoryOptions) {
    this.transport = options.transport;
    this.spreadsheetId = options.spreadsheetId;
    this.clock = options.clock ?? createSystemClock();
    this.serializer = options.serializer;
    const environment =
      options.environment ??
      (
        options.transport as {
          readonly environment?: 'staging' | 'production';
        }
      ).environment;
    if (environment !== undefined) {
      this.runtimeIdentity = {
        environment,
        spreadsheetId: options.spreadsheetId,
      };
    }
  }

  async listQuests(actor: AuthenticatedActor): Promise<readonly Quest[]> {
    const tables = await readFamilyQuestSheetTables(
      this.transport,
      this.spreadsheetId,
      ['Members', 'Quests'],
    );
    const members = this.decodeMembers(tables.Members);
    assertActiveMember(members, actor);
    return this.decodeTable(tables, 'Quests', decodeQuestRow);
  }

  async getQuest(
    actor: AuthenticatedActor,
    questId: Quest['id'],
  ): Promise<Quest> {
    const tables = await readFamilyQuestSheetTables(
      this.transport,
      this.spreadsheetId,
      ['Members', 'Quests'],
    );
    const members = this.decodeMembers(tables.Members);
    assertActiveMember(members, actor);
    const id = parseQuestId(questId);
    const quest = decodeEntityRows(
      tables.Quests as string[][],
      decodeQuestRow,
    ).find((candidate) => candidate.id === id);
    if (quest === undefined) {
      throw new NotFoundError('quest', id);
    }
    return quest;
  }

  async listQuestRevisions(
    actor: AuthenticatedActor,
    questId: Quest['id'],
  ): Promise<readonly QuestRevision[]> {
    return this.loadQuestChildRows(
      actor,
      questId,
      'Revisions',
      decodeQuestRevisionRow,
    );
  }

  async listProgressEvents(
    actor: AuthenticatedActor,
    questId: Quest['id'],
  ): Promise<readonly ProgressEvent[]> {
    return this.loadQuestChildRows(
      actor,
      questId,
      'QuestProgress',
      decodeProgressEventRow,
    );
  }

  async listMembers(actor: AuthenticatedActor): Promise<readonly Member[]> {
    const tables = await readFamilyQuestSheetTables(
      this.transport,
      this.spreadsheetId,
      ['Members'],
    );
    const members = this.decodeMembers(tables.Members);
    assertActiveMember(members, actor);
    return members;
  }

  async listCharacters(
    actor: AuthenticatedActor,
  ): Promise<readonly Character[]> {
    const tables = await readFamilyQuestSheetTables(
      this.transport,
      this.spreadsheetId,
      ['Members', 'Characters'],
    );
    const members = this.decodeMembers(tables.Members);
    assertActiveMember(members, actor);
    return decodeEntityRows(
      tables.Characters as string[][],
      decodeCharacterRow,
    );
  }

  async listInvitations(
    actor: AuthenticatedActor,
  ): Promise<readonly Invitation[]> {
    const tables = await readFamilyQuestSheetTables(
      this.transport,
      this.spreadsheetId,
      ['Members', 'Invitations'],
    );
    const members = this.decodeMembers(tables.Members);
    const member = assertActiveMember(members, actor);
    assertAdmin(member);
    return decodeEntityRows(
      tables.Invitations as string[][],
      decodeInvitationRow,
    );
  }

  async listAssets(
    actor: AuthenticatedActor,
  ): Promise<readonly AssetMetadata[]> {
    const tables = await readFamilyQuestSheetTables(
      this.transport,
      this.spreadsheetId,
      ['Members', 'Assets'],
    );
    const members = this.decodeMembers(tables.Members);
    assertActiveMember(members, actor);
    return this.decodeTable(tables, 'Assets', decodeAssetRow);
  }

  async resolveMemberByIdentity(
    identity: VerifiedIdentity,
  ): Promise<Member | null> {
    const validated = assertVerifiedIdentity(identity);
    const tables = await readFamilyQuestSheetTables(
      this.transport,
      this.spreadsheetId,
      ['Members'],
    );
    const match = this.decodeStoredMembers(tables.Members).find(
      (stored) =>
        stored.identity.provider === validated.provider &&
        stored.identity.subject === validated.subject,
    );
    return match?.member ?? null;
  }

  async createInvitation(
    actor: AuthenticatedActor,
    input: CreateInvitationInput,
  ): Promise<Invitation> {
    return this.runSerialized(async () => {
      const recipientLabel = assertText(
        input.recipientLabel,
        'invitation.recipientLabel',
        1,
        80,
      );
      const recipientIdentityProvider = assertEnum(
        input.recipientIdentityProvider,
        ['github', 'microsoft-entra'] as const,
        'invitation.recipientIdentityProvider',
      );
      const recipientIdentitySubject = assertText(
        input.recipientIdentitySubject,
        'invitation.recipientIdentitySubject',
        1,
        160,
      );
      const role = assertEnum(
        input.role,
        ['member', 'admin'] as const,
        'invitation.role',
      );
      const tokenHash = assertSha256Hex(
        input.tokenHash,
        'invitation.tokenHash',
      );
      const expiresAt = parseIsoDateTime(
        input.expiresAt,
        'invitation.expiresAt',
      );
      await this.recoverAllPendingRequests();
      const { tables, member, invitations, requests } =
        await this.loadAdminInvitationContext(actor);
      const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
      const actorKey = requestActorMember(member.id);
      const fingerprint = JSON.stringify({
        operation: 'createInvitation',
        actorMemberId: member.id,
        recipientLabel,
        recipientIdentityProvider,
        recipientIdentitySubject,
        role,
        expiresAt,
      });
      return this.executeDurable<Invitation>({
        currentTables: tables,
        requests,
        ...this.durableKey(
          actorKey,
          idempotencyKey,
          'createInvitation',
          fingerprint,
        ),
        createResult: () => {
          const issuedAt = this.clock.now();
          const invitation = assertValidInvitation({
            id: parseInvitationId(
              `invitation-synthetic-${invitations.length + 1}`,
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
          return { result: invitation, recordedAt: issuedAt };
        },
      });
    });
  }

  async revokeInvitation(
    actor: AuthenticatedActor,
    input: RevokeInvitationInput,
  ): Promise<Invitation> {
    return this.runSerialized(async () => {
      const invitationId = parseInvitationId(input.invitationId);
      const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
      await this.recoverAllPendingRequests();
      const { tables, member, invitations, requests } =
        await this.loadAdminInvitationContext(actor);
      const actorKey = requestActorMember(member.id);
      const fingerprint = JSON.stringify({
        operation: 'revokeInvitation',
        actorMemberId: member.id,
        invitationId,
      });
      return this.executeDurable<Invitation>({
        currentTables: tables,
        requests,
        ...this.durableKey(
          actorKey,
          idempotencyKey,
          'revokeInvitation',
          fingerprint,
        ),
        createResult: () => {
          const existing = this.findInvitation(invitations, invitationId);
          if (existing.status !== 'pending') {
            throw new AuthorizationError('Invitation is no longer pending.');
          }
          const revoked = assertValidInvitation({
            ...existing,
            status: 'revoked',
            revokedAt: this.clock.now(),
          });
          return {
            result: revoked,
            recordedAt: revoked.revokedAt as NonNullable<
              Invitation['revokedAt']
            >,
          };
        },
      });
    });
  }

  async claimInvitation(
    identity: VerifiedIdentity,
    input: ClaimInvitationInput,
  ): Promise<ClaimInvitationResult> {
    return this.runSerialized(async () => {
      const validatedIdentity = assertVerifiedIdentity(identity);
      const invitationId = parseInvitationId(input.invitationId);
      const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
      const tokenHash = assertSha256Hex(
        input.tokenHash,
        'invitation.tokenHash',
      );
      const memberId = parseMemberId(input.memberId);
      const displayName = assertText(
        input.displayName,
        'member.displayName',
        1,
        80,
      );
      await this.recoverAllPendingRequests();
      const tables = await readFamilyQuestSheetTables(
        this.transport,
        this.spreadsheetId,
        ['Members', 'Invitations', 'Requests'],
      );
      const storedMembers = this.decodeStoredMembers(tables.Members);
      const members = storedMembers.map((stored) => stored.member);
      const invitations = this.decodeTable(
        tables,
        'Invitations',
        decodeInvitationRow,
      );
      const requests = this.decodeTable(tables, 'Requests', decodeRequestRow);
      const actorKey = requestActorIdentity(validatedIdentity);
      const fingerprint = JSON.stringify({
        operation: 'claimInvitation',
        identity: validatedIdentity,
        invitationId,
        tokenHash,
        memberId,
        displayName,
      });
      return this.executeDurable<ClaimInvitationResult>({
        currentTables: tables,
        requests,
        ...this.durableKey(
          actorKey,
          idempotencyKey,
          'claimInvitation',
          fingerprint,
        ),
        createResult: () => {
          const existing = this.findInvitation(invitations, invitationId);
          if (existing.status === 'revoked') {
            throw new AuthorizationError('Invitation has been revoked.');
          }
          if (existing.status === 'accepted') {
            throw new AuthorizationError(
              'Invitation has already been accepted.',
            );
          }
          if (
            existing.recipientIdentityProvider !== validatedIdentity.provider ||
            existing.recipientIdentitySubject !== validatedIdentity.subject
          ) {
            throw new AuthorizationError(
              'Invitation is bound to a different recipient.',
            );
          }
          if (existing.tokenHash !== tokenHash) {
            throw new AuthenticationError('Invitation token is invalid.');
          }
          const acceptedAt = this.clock.now();
          if (Date.parse(existing.expiresAt) <= Date.parse(acceptedAt)) {
            throw new AuthenticationError(
              'Invitation token is invalid or expired.',
            );
          }
          if (members.some((candidate) => candidate.id === memberId)) {
            throw new DomainValidationError('memberId already exists.', {
              field: 'memberId',
            });
          }
          if (
            storedMembers.some(
              (stored) =>
                stored.identity.provider === validatedIdentity.provider &&
                stored.identity.subject === validatedIdentity.subject,
            )
          ) {
            throw new AuthorizationError(
              'A member is already bound to this identity.',
            );
          }
          const member = assertValidMember({
            id: memberId,
            displayName,
            role: existing.role,
            status: 'active',
            createdAt: acceptedAt,
          });
          const accepted = assertValidInvitation({
            ...existing,
            status: 'accepted',
            acceptedByMemberId: memberId,
          });
          return {
            result: { invitation: accepted, member },
            recordedAt: acceptedAt,
          };
        },
      });
    });
  }

  async transitionQuest(
    actor: AuthenticatedActor,
    input: TransitionQuestInput,
  ): Promise<QuestMutationResult> {
    return this.runSerialized(async () => {
      const questId = parseQuestId(input.questId);
      const expectedRevision = assertPositiveInteger(
        input.expectedRevision,
        'expectedRevision',
      );
      const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
      const transition = assertValidQuestTransitionRequest(input.transition);
      await this.recoverAllPendingRequests();
      const tables = await readFamilyQuestSheetTables(
        this.transport,
        this.spreadsheetId,
        ['Members', 'Quests', 'Revisions', 'QuestProgress', 'Requests'],
      );
      const members = this.decodeMembers(tables.Members);
      const member = assertActiveMember(members, actor);
      const quests = this.decodeTable(tables, 'Quests', decodeQuestRow);
      const requests = this.decodeTable(tables, 'Requests', decodeRequestRow);
      const actorKey = requestActorMember(member.id);
      const fingerprint = JSON.stringify({
        operation: 'transitionQuest',
        actorMemberId: member.id,
        questId,
        expectedRevision,
        transition: normalizeQuestTransitionRequest(transition),
      });
      return this.executeDurable<QuestMutationResult>({
        currentTables: tables,
        requests,
        ...this.durableKey(
          actorKey,
          idempotencyKey,
          'transitionQuest',
          fingerprint,
        ),
        createResult: () => {
          const quest = quests.find((candidate) => candidate.id === questId);
          if (quest === undefined) {
            throw new NotFoundError('quest', questId);
          }
          const occurredAt = this.clock.now();
          const mutation = applyQuestTransitionMutation({
            quest,
            expectedRevision,
            actorMemberId: member.id,
            occurredAt,
            transition,
          });
          return { result: mutation, recordedAt: occurredAt };
        },
      });
    });
  }

  private async loadQuestChildRows<T extends { readonly questId: Quest['id'] }>(
    actor: AuthenticatedActor,
    questId: Quest['id'],
    sheet: 'Revisions' | 'QuestProgress',
    decode: (row: readonly string[]) => T,
  ): Promise<readonly T[]> {
    const tables = await readFamilyQuestSheetTables(
      this.transport,
      this.spreadsheetId,
      ['Members', 'Quests', sheet],
    );
    const members = this.decodeMembers(tables.Members);
    assertActiveMember(members, actor);
    const id = parseQuestId(questId);
    const questExists = this.decodeTable(tables, 'Quests', decodeQuestRow).some(
      (quest) => quest.id === id,
    );
    if (!questExists) {
      throw new NotFoundError('quest', id);
    }
    return this.decodeTable(tables, sheet, decode).filter(
      (entry) => entry.questId === id,
    );
  }

  private decodeTable<T>(
    tables: FamilyQuestSheetTables,
    sheet: FamilyQuestSheetName,
    decode: (row: readonly string[]) => T,
  ): T[] {
    return decodeEntityRows(tables[sheet] as string[][], decode);
  }

  private async loadAdminInvitationContext(actor: AuthenticatedActor): Promise<{
    readonly tables: FamilyQuestSheetTables;
    readonly member: Member;
    readonly invitations: readonly Invitation[];
    readonly requests: readonly DurableRequestRecord[];
  }> {
    const tables = await readFamilyQuestSheetTables(
      this.transport,
      this.spreadsheetId,
      ['Members', 'Invitations', 'Requests'],
    );
    const members = this.decodeMembers(tables.Members);
    const member = assertActiveMember(members, actor);
    assertAdmin(member);
    return {
      tables,
      member,
      invitations: this.decodeTable(tables, 'Invitations', decodeInvitationRow),
      requests: this.decodeTable(tables, 'Requests', decodeRequestRow),
    };
  }

  private durableKey(
    actorKey: string,
    idempotencyKey: ReturnType<typeof parseIdempotencyKey>,
    operation: string,
    fingerprint: string,
  ): Pick<
    DurableOperation<unknown>,
    'requestKey' | 'actorKey' | 'idempotencyKey' | 'operation' | 'fingerprint'
  > {
    return {
      requestKey: buildRequestKey(actorKey, idempotencyKey),
      actorKey,
      idempotencyKey,
      operation,
      fingerprint,
    };
  }

  private findInvitation(
    invitations: readonly Invitation[],
    invitationId: Invitation['id'],
  ): Invitation {
    const existing = invitations.find(
      (invitation) => invitation.id === invitationId,
    );
    if (existing === undefined) {
      throw new NotFoundError('invitation', invitationId);
    }
    return existing;
  }

  private async recoverAllPendingRequests(): Promise<void> {
    const tables = await readFamilyQuestSheetTables(
      this.transport,
      this.spreadsheetId,
      FAMILY_QUEST_SHEET_NAMES,
    );
    const requests = this.decodeTable(tables, 'Requests', decodeRequestRow);
    for (const request of requests) {
      if (request.status !== 'pending') {
        continue;
      }
      const planned = buildPlannedWrites(request.operation, request.result);
      await this.applyPlannedWrites(planned, tables);
      const completed: DurableRequestRecord = {
        ...request,
        status: 'completed',
      };
      const updatedRequests = requests.map((candidate) =>
        candidate.requestKey === request.requestKey ? completed : candidate,
      );
      await this.writeRequests(updatedRequests);
    }
  }

  private decodeMembers(
    rows: readonly (readonly string[])[] | undefined,
  ): Member[] {
    return this.decodeStoredMembers(rows).map((stored) => stored.member);
  }

  private decodeStoredMembers(
    rows: readonly (readonly string[])[] | undefined,
  ): StoredMember[] {
    return decodeEntityRows(rows as string[][], decodeMemberRow);
  }

  private runSerialized<T>(operation: () => Promise<T>): Promise<T> {
    if (this.serializer === undefined) {
      throw new AuthorizationError(
        'Family Quest Sheets mutations require an explicit single-writer serializer.',
      );
    }
    return this.serializer.runExclusive(operation);
  }

  private async executeDurable<T>(operation: DurableOperation<T>): Promise<T> {
    const existing = operation.requests.find(
      (request) => request.requestKey === operation.requestKey,
    );
    if (existing !== undefined) {
      if (existing.fingerprint !== operation.fingerprint) {
        throw new IdempotencyConflictError();
      }
      return existing.result as T;
    }

    const { result, recordedAt } = operation.createResult();
    const pending: DurableRequestRecord = {
      requestKey: operation.requestKey,
      actorKey: operation.actorKey,
      idempotencyKey: operation.idempotencyKey,
      operation: operation.operation,
      fingerprint: operation.fingerprint,
      status: 'pending',
      createdAt: recordedAt,
      updatedAt: recordedAt,
      result,
    };
    await this.writeRequests([...operation.requests, pending]);
    await this.applyPlannedWrites(
      buildPlannedWrites(operation.operation, result),
      operation.currentTables,
    );
    const completed: DurableRequestRecord = { ...pending, status: 'completed' };
    await this.writeRequests([...operation.requests, completed]);
    return result;
  }

  private async applyPlannedWrites(
    planned: PlannedWrites,
    currentTables: FamilyQuestSheetTables,
  ): Promise<void> {
    const updates: FamilyQuestSheetTables = {};
    for (const sheet of Object.keys(planned) as FamilyQuestSheetName[]) {
      const plannedRows = planned[sheet] as readonly (readonly string[])[];
      const currentRows = (
        currentTables[sheet] as readonly (readonly string[])[]
      )
        .slice(1)
        .map((row) => [...row]);
      for (const plannedRow of plannedRows) {
        const index = currentRows.findIndex((row) => row[0] === plannedRow[0]);
        if (index === -1) {
          currentRows.push([...plannedRow]);
          continue;
        }
        const existingRow = currentRows[index] as string[];
        if (
          !rowsEqual(existingRow, plannedRow) &&
          !canReplaceRow(sheet, existingRow, plannedRow)
        ) {
          throw new DomainValidationError(
            `Partial-write recovery conflict on sheet ${sheet} key ${String(plannedRow[0])}.`,
            { field: `${sheet}.row` },
          );
        }
        currentRows[index] = [...plannedRow];
      }
      updates[sheet] = encodeEntityTable(sheet, currentRows);
    }
    await writeFamilyQuestSheetTables(
      {
        transport: this.transport,
        spreadsheetId: this.spreadsheetId,
      } satisfies SheetSchemaOperationOptions,
      updates,
    );
  }

  private async writeRequests(
    requests: readonly DurableRequestRecord[],
  ): Promise<void> {
    const table = encodeEntityTable(
      'Requests',
      requests.map((request) => encodeRequestRow(request)),
    );
    await this.transport.batchUpdateValues(
      this.spreadsheetId,
      [
        {
          range: sheetWriteRange('Requests'),
          majorDimension: 'ROWS',
          values: table,
        },
      ],
      'RAW',
    );
  }
}
