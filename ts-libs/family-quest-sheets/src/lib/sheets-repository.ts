import {
  AuthorizationError,
  DomainValidationError,
  IdempotencyConflictError,
  NotFoundError,
  assertActiveMember,
  assertAdmin,
  assertClaimableInvitation,
  assertValidFamilyQuestRequest,
  assertValidInvitation,
  assertValidMember,
  assertVerifiedIdentity,
  buildInvitationId,
  createSystemClock,
  parseIdempotencyKey,
  parseInvitationId,
  parseMemberId,
  parseQuestId,
  requestsMatch,
  validateCreateInvitationInput,
  validateRequestSubmission,
  type AssetMetadata,
  type AuthenticatedActor,
  type Character,
  type ClaimInvitationInput,
  type ClaimInvitationResult,
  type Clock,
  type CreateInvitationInput,
  type FamilyQuestRepository,
  type FamilyQuestRequest,
  type Invitation,
  type Member,
  type ProgressEvent,
  type Quest,
  type QuestRevision,
  type RevokeInvitationInput,
  type ValidatedRequestSubmission,
  type VerifiedIdentity,
} from '@peterjokumsen/family-quest/domain';
import type { FamilyQuestRuntimeEnvironment } from './google-drive-transport';
import {
  decodeAssetRow,
  decodeCharacterRow,
  decodeInvitationRow,
  decodeMemberRow,
  decodeProgressRow,
  decodeQuestRow,
  decodeRequestRow,
  decodeRevisionRow,
  decodeTableRows,
  encodeInvitationRow,
  encodeMemberRow,
  encodeRequestRow,
} from './rows';
import type { FamilyQuestRuntimeIdentity } from './runtime-verification';
import {
  FAMILY_QUEST_SHEET_NAMES,
  assertFamilyQuestSheetHeader,
} from './schema';
import type {
  GoogleSheetsTransport,
  SheetCellValue,
  SheetsTransportDataUpdate,
} from './transport';

export interface SheetsFamilyQuestRepositoryOptions {
  readonly transport: GoogleSheetsTransport;
  readonly spreadsheetId: string;
  readonly environment?: FamilyQuestRuntimeEnvironment;
  readonly clock?: Clock;
  readonly writeEnabled?: boolean;
}

type TableRows = readonly (readonly SheetCellValue[])[];

function rowsEqual(
  left: readonly SheetCellValue[],
  right: readonly SheetCellValue[],
): boolean {
  const width = Math.max(left.length, right.length);
  for (let index = 0; index < width; index += 1) {
    const leftCell = left[index] ?? '';
    const rightCell = right[index] ?? '';
    if (String(leftCell) !== String(rightCell)) {
      return false;
    }
  }
  return true;
}

/**
 * The single sheets repository. Canonical content tabs are read-only: the only
 * writes exposed by this class are appending to Requests and the narrow
 * security-only invitation/member operations. Every write fails closed unless
 * writeEnabled is explicitly true and is serialized within this process.
 */
export class SheetsFamilyQuestRepository implements FamilyQuestRepository {
  readonly runtimeIdentity?: FamilyQuestRuntimeIdentity;
  private readonly transport: GoogleSheetsTransport;
  private readonly spreadsheetId: string;
  private readonly clock: Clock;
  private readonly writeEnabled: boolean;
  private writeTail: Promise<void> = Promise.resolve();

  constructor(options: SheetsFamilyQuestRepositoryOptions) {
    this.transport = options.transport;
    this.spreadsheetId = options.spreadsheetId;
    this.clock = options.clock ?? createSystemClock();
    this.writeEnabled = options.writeEnabled === true;
    if (options.environment !== undefined) {
      this.runtimeIdentity = {
        environment: options.environment,
        spreadsheetId: options.spreadsheetId,
      };
    }
  }

  async listQuests(actor: AuthenticatedActor): Promise<readonly Quest[]> {
    const tables = await this.readTables(['Members', 'Quests']);
    this.authorizeActor(tables['Members'] ?? [], actor);
    return this.decodeTable(tables['Quests'] ?? [], 'Quests', decodeQuestRow);
  }

  async getQuest(
    actor: AuthenticatedActor,
    questId: Quest['id'],
  ): Promise<Quest> {
    const tables = await this.readTables(['Members', 'Quests']);
    this.authorizeActor(tables['Members'] ?? [], actor);
    const id = parseQuestId(questId);
    const quest = this.decodeTable(
      tables['Quests'] ?? [],
      'Quests',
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
    const tables = await this.readTables(['Members', 'Quests', 'Revisions']);
    this.authorizeActor(tables['Members'] ?? [], actor);
    const id = parseQuestId(questId);
    const exists = this.decodeTable(
      tables['Quests'] ?? [],
      'Quests',
      decodeQuestRow,
    ).some((quest) => quest.id === id);
    if (!exists) {
      throw new NotFoundError('quest', id);
    }
    return this.decodeTable(
      tables['Revisions'] ?? [],
      'Revisions',
      decodeRevisionRow,
    ).filter(
      (revision) =>
        revision.entityType === 'quest' && revision.entityId === String(id),
    );
  }

  async listProgressEvents(
    actor: AuthenticatedActor,
    questId: Quest['id'],
  ): Promise<readonly ProgressEvent[]> {
    const tables = await this.readTables([
      'Members',
      'Quests',
      'QuestProgress',
    ]);
    this.authorizeActor(tables['Members'] ?? [], actor);
    const id = parseQuestId(questId);
    const exists = this.decodeTable(
      tables['Quests'] ?? [],
      'Quests',
      decodeQuestRow,
    ).some((quest) => quest.id === id);
    if (!exists) {
      throw new NotFoundError('quest', id);
    }
    return this.decodeTable(
      tables['QuestProgress'] ?? [],
      'QuestProgress',
      decodeProgressRow,
    ).filter((event) => event.questId === id);
  }

  async listMembers(actor: AuthenticatedActor): Promise<readonly Member[]> {
    const tables = await this.readTables(['Members']);
    this.authorizeActor(tables['Members'] ?? [], actor);
    return this.decodeTable(
      tables['Members'] ?? [],
      'Members',
      decodeMemberRow,
    );
  }

  async listCharacters(
    actor: AuthenticatedActor,
  ): Promise<readonly Character[]> {
    const tables = await this.readTables(['Members', 'Characters']);
    this.authorizeActor(tables['Members'] ?? [], actor);
    return this.decodeTable(
      tables['Characters'] ?? [],
      'Characters',
      decodeCharacterRow,
    );
  }

  async listAssets(
    actor: AuthenticatedActor,
  ): Promise<readonly AssetMetadata[]> {
    const tables = await this.readTables(['Members', 'Assets']);
    this.authorizeActor(tables['Members'] ?? [], actor);
    return this.decodeTable(tables['Assets'] ?? [], 'Assets', decodeAssetRow);
  }

  async resolveMemberByIdentity(
    identity: VerifiedIdentity,
  ): Promise<Member | null> {
    const validated = assertVerifiedIdentity(identity);
    const tables = await this.readTables(['Members']);
    const matches = this.decodeTable(
      tables['Members'] ?? [],
      'Members',
      decodeMemberRow,
    ).filter(
      (member) =>
        member.identityProvider === validated.provider &&
        member.identitySubject === validated.subject,
    );
    return matches.length === 1 ? (matches[0] as Member) : null;
  }

  async listInvitations(
    actor: AuthenticatedActor,
  ): Promise<readonly Invitation[]> {
    const tables = await this.readTables(['Members', 'Invitations']);
    const member = this.authorizeActor(tables['Members'] ?? [], actor);
    assertAdmin(member);
    return this.decodeTable(
      tables['Invitations'] ?? [],
      'Invitations',
      decodeInvitationRow,
    );
  }

  async createInvitation(
    actor: AuthenticatedActor,
    input: CreateInvitationInput,
  ): Promise<Invitation> {
    this.assertWriteEnabled('invitation creation');
    const validated = validateCreateInvitationInput(input);
    const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
    return this.runExclusive(async () => {
      const tables = await this.readTables(['Members', 'Invitations']);
      const member = this.authorizeActor(tables['Members'] ?? [], actor);
      assertAdmin(member);
      const id = buildInvitationId(member.id, String(idempotencyKey));
      const existing = this.decodeTable(
        tables['Invitations'] ?? [],
        'Invitations',
        decodeInvitationRow,
      ).find((invitation) => invitation.id === id);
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
      const invitation = assertValidInvitation({
        id,
        ...validated,
        issuedByMemberId: member.id,
        issuedAt: this.clock.now(),
        status: 'pending',
      });
      await this.appendRow('Invitations', encodeInvitationRow(invitation));
      return invitation;
    });
  }

  async revokeInvitation(
    actor: AuthenticatedActor,
    input: RevokeInvitationInput,
  ): Promise<Invitation> {
    this.assertWriteEnabled('invitation revocation');
    const invitationId = parseInvitationId(input.invitationId);
    parseIdempotencyKey(input.idempotencyKey);
    return this.runExclusive(async () => {
      const tables = await this.readTables(['Members', 'Invitations']);
      const member = this.authorizeActor(tables['Members'] ?? [], actor);
      assertAdmin(member);
      const invitations = this.decodeTable(
        tables['Invitations'] ?? [],
        'Invitations',
        decodeInvitationRow,
      );
      const existing = invitations.find(
        (invitation) => invitation.id === invitationId,
      );
      if (existing === undefined) {
        throw new NotFoundError('invitation', invitationId);
      }
      if (existing.status === 'revoked') {
        return existing;
      }
      if (existing.status !== 'pending') {
        throw new AuthorizationError('Invitation is no longer pending.');
      }
      const revoked = assertValidInvitation({
        ...existing,
        status: 'revoked',
        revokedAt: this.clock.now(),
      });
      await this.replaceRow(
        'Invitations',
        invitationId,
        encodeInvitationRow(revoked),
      );
      return revoked;
    });
  }

  async claimInvitation(
    identity: VerifiedIdentity,
    input: ClaimInvitationInput,
  ): Promise<ClaimInvitationResult> {
    this.assertWriteEnabled('invitation claim');
    const validatedIdentity = assertVerifiedIdentity(identity);
    const invitationId = parseInvitationId(input.invitationId);
    parseIdempotencyKey(input.idempotencyKey);
    const tokenHash = input.tokenHash;
    const memberId = parseMemberId(input.memberId);
    const displayName = input.displayName;
    return this.runExclusive(async () => {
      const tables = await this.readTables(['Members', 'Invitations']);
      const members = this.decodeTable(
        tables['Members'] ?? [],
        'Members',
        decodeMemberRow,
      );
      const invitations = this.decodeTable(
        tables['Invitations'] ?? [],
        'Invitations',
        decodeInvitationRow,
      );
      const invitation = invitations.find(
        (candidate) => candidate.id === invitationId,
      );
      if (invitation === undefined) {
        throw new NotFoundError('invitation', invitationId);
      }
      if (invitation.status === 'accepted') {
        if (
          invitation.acceptedByMemberId === memberId &&
          invitation.recipientIdentityProvider === validatedIdentity.provider &&
          invitation.recipientIdentitySubject === validatedIdentity.subject
        ) {
          const existingMember = members.find(
            (candidate) => candidate.id === memberId,
          );
          if (existingMember !== undefined) {
            return { invitation, member: existingMember };
          }
          const recoveredMember = assertValidMember({
            id: memberId,
            displayName,
            role: invitation.role,
            status: 'active',
            createdAt: invitation.claimedAt ?? this.clock.now(),
            identityProvider: validatedIdentity.provider,
            identitySubject: validatedIdentity.subject,
          });
          await this.appendRow('Members', encodeMemberRow(recoveredMember));
          return { invitation, member: recoveredMember };
        }
        throw new AuthorizationError('Invitation has already been accepted.');
      }
      const acceptedAt = this.clock.now();
      assertClaimableInvitation(
        invitation,
        validatedIdentity,
        tokenHash,
        acceptedAt,
      );
      if (members.some((candidate) => candidate.id === memberId)) {
        throw new DomainValidationError('memberId already exists.', {
          field: 'memberId',
        });
      }
      if (
        members.some(
          (candidate) =>
            candidate.identityProvider !== undefined &&
            candidate.identitySubject !== undefined &&
            candidate.identityProvider === validatedIdentity.provider &&
            candidate.identitySubject === validatedIdentity.subject,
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
      await this.writeRows([
        {
          sheet: 'Invitations',
          id: String(invitationId),
          row: encodeInvitationRow(accepted),
          mode: 'update',
        },
        { sheet: 'Members', row: encodeMemberRow(member), mode: 'append' },
      ]);
      return { invitation: accepted, member };
    });
  }

  async submitRequest(
    actor: AuthenticatedActor,
    input: unknown,
  ): Promise<FamilyQuestRequest> {
    this.assertWriteEnabled('request submission');
    return this.runExclusive(async () => {
      const tables = await this.readTables(['Members', 'Requests']);
      const member = this.authorizeActor(tables['Members'] ?? [], actor);
      const submission = validateRequestSubmission(actor, input);
      const requests = this.decodeTable(
        tables['Requests'] ?? [],
        'Requests',
        decodeRequestRow,
      );
      const existing = requests.find(
        (candidate) => candidate.id === submission.id,
      );
      if (existing !== undefined) {
        if (requestsMatch(existing, submission, member.id)) {
          return existing;
        }
        throw new IdempotencyConflictError();
      }
      await this.assertRequestTarget(submission, member);
      const requestedAt = this.clock.now();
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
      await this.appendRow('Requests', encodeRequestRow(request));
      return request;
    });
  }

  async listRequests(
    actor: AuthenticatedActor,
  ): Promise<readonly FamilyQuestRequest[]> {
    const tables = await this.readTables(['Members', 'Requests']);
    this.authorizeActor(tables['Members'] ?? [], actor);
    return this.decodeTable(
      tables['Requests'] ?? [],
      'Requests',
      decodeRequestRow,
    );
  }

  private async assertRequestTarget(
    submission: ValidatedRequestSubmission,
    member: Member,
  ): Promise<void> {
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
        return;
      case 'content.edit': {
        const entityType = submission.payload['entityType'];
        if (entityType === 'quest') {
          const tables = await this.readTables(['Quests']);
          const exists = this.decodeTable(
            tables['Quests'] ?? [],
            'Quests',
            decodeQuestRow,
          ).some((quest) => quest.id === target);
          if (!exists) {
            throw new DomainValidationError(
              `Quest '${target}' was not found.`,
              {
                field: 'request.targetEntityId',
              },
            );
          }
        } else {
          const tables = await this.readTables(['Characters']);
          const exists = this.decodeTable(
            tables['Characters'] ?? [],
            'Characters',
            decodeCharacterRow,
          ).some((character) => character.id === target);
          if (!exists) {
            throw new DomainValidationError(
              `Character '${target}' was not found.`,
              { field: 'request.targetEntityId' },
            );
          }
        }
        return;
      }
      case 'content.revert': {
        const tables = await this.readTables(['Quests', 'Revisions']);
        const exists = this.decodeTable(
          tables['Quests'] ?? [],
          'Quests',
          decodeQuestRow,
        ).some((quest) => quest.id === target);
        if (!exists) {
          throw new DomainValidationError(`Quest '${target}' was not found.`, {
            field: 'request.targetEntityId',
          });
        }
        const revisionId = String(submission.payload['revisionId']);
        const revision = this.decodeTable(
          tables['Revisions'] ?? [],
          'Revisions',
          decodeRevisionRow,
        ).find((candidate) => candidate.id === revisionId);
        if (
          revision === undefined ||
          revision.entityType !== 'quest' ||
          revision.entityId !== target
        ) {
          throw new DomainValidationError(
            'Revision was not found for the quest.',
            { field: 'request.payload.revisionId' },
          );
        }
        if (revision.snapshot === null) {
          throw new DomainValidationError(
            'Historical revisions without a snapshot cannot be reverted.',
            { field: 'request.payload.revisionId' },
          );
        }
        return;
      }
      default: {
        const tables = await this.readTables(['Quests']);
        const exists = this.decodeTable(
          tables['Quests'] ?? [],
          'Quests',
          decodeQuestRow,
        ).some((quest) => quest.id === target);
        if (!exists) {
          throw new DomainValidationError(`Quest '${target}' was not found.`, {
            field: 'request.targetEntityId',
          });
        }
      }
    }
  }

  private async readTables(
    names: readonly string[],
  ): Promise<Record<string, TableRows>> {
    const valueRanges = await this.transport.batchGetValues(
      this.spreadsheetId,
      names,
    );
    const result: Record<string, TableRows> = {};
    names.forEach((name, index) => {
      const range = valueRanges[index];
      const rangeName = range?.range.split('!')[0] ?? name;
      result[rangeName] = range?.values ?? [];
    });
    return result;
  }

  private authorizeActor(rows: TableRows, actor: AuthenticatedActor): Member {
    const members = this.decodeTable(rows, 'Members', decodeMemberRow);
    return assertActiveMember(members, actor);
  }

  private decodeTable<T>(
    rows: TableRows,
    sheet: string,
    decode: (row: readonly SheetCellValue[]) => T,
  ): T[] {
    return decodeTableRows(sheet, rows, decode);
  }

  private assertWriteEnabled(operation: string): void {
    if (!this.writeEnabled) {
      throw new AuthorizationError(
        `Family Quest ${operation} is disabled without explicit write activation.`,
      );
    }
  }

  private runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.writeTail;
    let release!: () => void;
    this.writeTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return previous.then(operation).finally(() => release());
  }

  private async rawTable(sheet: string): Promise<SheetCellValue[][]> {
    const valueRanges = await this.transport.batchGetValues(
      this.spreadsheetId,
      [sheet],
    );
    const rows = ((valueRanges[0]?.values ?? []) as SheetCellValue[][]).map(
      (row) => [...row],
    );
    assertFamilyQuestSheetHeader(sheet, rows[0]);
    return rows;
  }

  private async appendRow(sheet: string, row: SheetCellValue[]): Promise<void> {
    const rows = await this.rawTable(sheet);
    await this.transport.batchUpdateValues(
      this.spreadsheetId,
      [
        {
          range: `${sheet}!A${rows.length + 1}`,
          majorDimension: 'ROWS',
          values: [row],
        },
      ],
      'RAW',
    );
  }

  private async replaceRow(
    sheet: string,
    id: string,
    row: SheetCellValue[],
  ): Promise<void> {
    const rows = await this.rawTable(sheet);
    const index = rows
      .slice(1)
      .findIndex((candidate) => String(candidate[0] ?? '') === id);
    if (index === -1) {
      throw new NotFoundError(sheet, id);
    }
    await this.transport.batchUpdateValues(
      this.spreadsheetId,
      [
        {
          range: `${sheet}!A${index + 2}`,
          majorDimension: 'ROWS',
          values: [row],
        },
      ],
      'RAW',
    );
  }

  private async writeRows(
    operations: readonly {
      readonly sheet: string;
      readonly id?: string;
      readonly row: SheetCellValue[];
      readonly mode: 'append' | 'update';
    }[],
  ): Promise<void> {
    const updates: SheetsTransportDataUpdate[] = [];
    for (const operation of operations) {
      const rows = await this.rawTable(operation.sheet);
      if (operation.mode === 'append') {
        updates.push({
          range: `${operation.sheet}!A${rows.length + 1}`,
          majorDimension: 'ROWS',
          values: [operation.row],
        });
      } else {
        const index = rows
          .slice(1)
          .findIndex(
            (candidate) => String(candidate[0] ?? '') === operation.id,
          );
        if (index === -1) {
          throw new NotFoundError(operation.sheet, operation.id ?? '');
        }
        updates.push({
          range: `${operation.sheet}!A${index + 2}`,
          majorDimension: 'ROWS',
          values: [operation.row],
        });
      }
    }
    await this.transport.batchUpdateValues(this.spreadsheetId, updates, 'RAW');
  }
}

export function assertCanonicalSheetsRepository(
  repository: unknown,
): asserts repository is SheetsFamilyQuestRepository {
  if (!(repository instanceof SheetsFamilyQuestRepository)) {
    throw new Error('Expected canonical Family Quest Sheets repository.');
  }
}

export const CANONICAL_FAMILY_QUEST_SHEETS = [
  ...FAMILY_QUEST_SHEET_NAMES,
] as const;
