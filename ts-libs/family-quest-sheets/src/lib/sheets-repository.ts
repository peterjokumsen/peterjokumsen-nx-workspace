import {
  assertActiveMember,
  assertAdmin,
  assertClaimableInvitation,
  assertValidFamilyQuestRequest,
  assertValidInvitation,
  assertValidMember,
  assertVerifiedIdentity,
  AuthorizationError,
  buildInvitationId,
  createSystemClock,
  DomainValidationError,
  IdempotencyConflictError,
  NotFoundError,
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
  assertFamilyQuestSheetHeader,
  FAMILY_QUEST_SHEET_HEADERS,
} from './schema';
import {
  SheetsTransportError,
  type GoogleSheetsTransport,
  type SheetCellValue,
} from './transport';

export interface SheetsFamilyQuestRepositoryOptions {
  readonly transport: GoogleSheetsTransport;
  readonly spreadsheetId: string;
  readonly environment?: FamilyQuestRuntimeEnvironment;
  readonly clock?: Clock;
  readonly writeEnabled?: boolean;
}

type TableRows = readonly (readonly SheetCellValue[])[];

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
    return this.loadQuestScopedRows(
      actor,
      questId,
      'Revisions',
      decodeRevisionRow,
      (revision, id) =>
        revision.entityType === 'quest' && revision.entityId === id,
    );
  }

  async listProgressEvents(
    actor: AuthenticatedActor,
    questId: Quest['id'],
  ): Promise<readonly ProgressEvent[]> {
    return this.loadQuestScopedRows(
      actor,
      questId,
      'QuestProgress',
      decodeProgressRow,
      (event, id) => event.questId === id,
    );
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
      const { member, invitations } = await this.loadAdminInvitations(actor);
      const id = buildInvitationId(member.id, String(idempotencyKey));
      const existing = invitations.find((invitation) => invitation.id === id);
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
      await this.appendSheetRow('Invitations', encodeInvitationRow(invitation));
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
      const { invitations } = await this.loadAdminInvitations(actor);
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
          await this.appendSheetRow(
            'Members',
            encodeMemberRow(recoveredMember),
          );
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
      await this.replaceRow(
        'Invitations',
        invitationId,
        encodeInvitationRow(accepted),
      );
      await this.appendSheetRow('Members', encodeMemberRow(member));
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
      const existing = this.requestEntries(tables['Requests'] ?? []).find(
        (entry) => entry.request.id === submission.id,
      );
      if (existing !== undefined) {
        if (requestsMatch(existing.request, submission, member.id)) {
          return existing.request;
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
      try {
        await this.transport.appendValues(
          this.spreadsheetId,
          'Requests!A1',
          [encodeRequestRow(request)],
          { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' },
        );
      } catch (error) {
        const reconciled = await this.reconcileRequestAppend(
          submission,
          member,
          true,
        );
        if (reconciled !== null) {
          return reconciled;
        }
        throw error;
      }
      return (await this.reconcileRequestAppend(
        submission,
        member,
        false,
      )) as FamilyQuestRequest;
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

  private async loadAdminInvitations(actor: AuthenticatedActor): Promise<{
    readonly member: Member;
    readonly invitations: readonly Invitation[];
  }> {
    const tables = await this.readTables(['Members', 'Invitations']);
    const member = this.authorizeActor(tables['Members'] ?? [], actor);
    assertAdmin(member);
    return {
      member,
      invitations: this.decodeTable(
        tables['Invitations'] ?? [],
        'Invitations',
        decodeInvitationRow,
      ),
    };
  }

  private async assertTargetExists(
    sheet: 'Quests' | 'Characters',
    target: string,
  ): Promise<void> {
    const tables = await this.readTables([sheet]);
    const exists =
      sheet === 'Quests'
        ? this.decodeTable(
            tables['Quests'] ?? [],
            'Quests',
            decodeQuestRow,
          ).some((quest) => quest.id === target)
        : this.decodeTable(
            tables['Characters'] ?? [],
            'Characters',
            decodeCharacterRow,
          ).some((character) => character.id === target);
    if (!exists) {
      const label = sheet === 'Quests' ? 'Quest' : 'Character';
      throw new DomainValidationError(`${label} '${target}' was not found.`, {
        field: 'request.targetEntityId',
      });
    }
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
        await this.assertTargetExists(
          entityType === 'quest' ? 'Quests' : 'Characters',
          target,
        );
        return;
      }
      case 'content.revert': {
        await this.assertTargetExists('Quests', target);
        const tables = await this.readTables(['Revisions']);
        const rawRevisionId = submission.payload['revisionId'];
        if (typeof rawRevisionId !== 'string') {
          throw new DomainValidationError(
            'request.payload.revisionId must be text.',
            { field: 'request.payload.revisionId' },
          );
        }
        const revision = this.decodeTable(
          tables['Revisions'] ?? [],
          'Revisions',
          decodeRevisionRow,
        ).find((candidate) => candidate.id === rawRevisionId);
        if (revision?.entityType !== 'quest' || revision.entityId !== target) {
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
      default:
        await this.assertTargetExists('Quests', target);
    }
  }

  private async loadQuestScopedRows<T>(
    actor: AuthenticatedActor,
    questId: Quest['id'],
    sheet: string,
    decode: (row: readonly SheetCellValue[]) => T,
    matches: (entry: T, questId: string) => boolean,
  ): Promise<T[]> {
    const tables = await this.readTables(['Members', 'Quests', sheet]);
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
    return this.decodeTable(tables[sheet] ?? [], sheet, decode).filter(
      (entry) => matches(entry, String(id)),
    );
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

  private requestEntries(rows: TableRows): readonly {
    readonly rowNumber: number;
    readonly request: FamilyQuestRequest;
  }[] {
    if (rows.length === 0) {
      throw new DomainValidationError(
        'Family Quest sheet Requests is missing headers.',
        { field: 'Requests.headers' },
      );
    }
    assertFamilyQuestSheetHeader('Requests', rows[0]);
    return rows
      .slice(1)
      .flatMap((row, index) =>
        row.some((cell) => cell !== '')
          ? [{ rowNumber: index + 2, request: decodeRequestRow(row) }]
          : [],
      );
  }

  private async reconcileRequestAppend(
    submission: ValidatedRequestSubmission,
    member: Member,
    allowMissing: boolean,
  ): Promise<FamilyQuestRequest | null> {
    const entries = this.requestEntries(await this.rawTable('Requests')).filter(
      (entry) => entry.request.id === submission.id,
    );
    if (entries.length === 0) {
      if (allowMissing) {
        return null;
      }
      throw new SheetsTransportError(
        'Family Quest request append could not be verified.',
        503,
      );
    }
    const [first, ...rest] = entries as [
      (typeof entries)[number],
      ...(typeof entries)[number][],
    ];
    if (!requestsMatch(first.request, submission, member.id)) {
      const ownRows = rest.filter((entry) =>
        requestsMatch(entry.request, submission, member.id),
      );
      await this.clearRequestRows(ownRows.map((entry) => entry.rowNumber));
      throw new IdempotencyConflictError();
    }
    await this.clearRequestRows(rest.map((entry) => entry.rowNumber));
    return first.request;
  }

  private async clearRequestRows(rowNumbers: readonly number[]): Promise<void> {
    if (rowNumbers.length === 0) {
      return;
    }
    const width = (FAMILY_QUEST_SHEET_HEADERS['Requests'] as readonly string[])
      .length;
    const blankRow = new Array<SheetCellValue>(width).fill('');
    await this.transport.batchUpdateValues(
      this.spreadsheetId,
      rowNumbers.map((rowNumber) => ({
        range: `Requests!A${rowNumber}`,
        majorDimension: 'ROWS' as const,
        values: [blankRow],
      })),
      'RAW',
    );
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

  private async appendSheetRow(
    sheet: string,
    row: SheetCellValue[],
  ): Promise<void> {
    await this.transport.appendValues(
      this.spreadsheetId,
      `${sheet}!A1`,
      [row],
      { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' },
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
}
