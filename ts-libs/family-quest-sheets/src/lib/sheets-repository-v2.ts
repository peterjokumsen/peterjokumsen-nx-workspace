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
  assertSha256Hex,
  assertText,
  assertValidAssetMetadata,
  assertValidInvitation,
  assertValidMember,
  assertValidProgressEvent,
  assertValidQuest,
  assertValidQuestRevision,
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
  type QuestId,
  type QuestMutationResult,
  type QuestRevision,
  type RevokeInvitationInput,
  type TransitionQuestInput,
  type VerifiedIdentity,
} from '@peterjokumsen/family-quest/domain';
import {
  decodeAssetRowV2,
  decodeCharacterRowV2,
  decodeInvitationRowV2,
  decodeMemberRowV2,
  decodeMutationJournalRowV2,
  decodeQuestProgressRowV2,
  decodeQuestRowV2,
  decodeRevisionRowV2,
  encodeInvitationRowV2,
  encodeMemberRowV2,
  encodeMutationJournalRowV2,
  encodeQuestProgressRowV2,
  encodeQuestRevisionRowV2,
  encodeQuestRowV2,
  type AssetRecordV2,
  type DurableRequestRecord,
} from './rows';
import type { FamilyQuestRuntimeIdentity } from './runtime-verification';
import {
  FAMILY_QUEST_V2_SHEET_HEADERS,
  type FamilyQuestV2SheetName,
} from './schema';
import { sha256Hex } from './schema-contract';
import {
  assertFamilyQuestV2SheetHeader,
  validateFamilyQuestV2Table,
} from './schema-v2-validation';
import type { WriteSerializer } from './serializer';
import type {
  GoogleSheetsTransport,
  SheetCellValue,
  SheetsTransportDataUpdate,
} from './transport';

export type FamilyQuestV2Activation = 'disabled' | 'enabled';
export const FAMILY_QUEST_V2_ACTIVATION_DEFAULT: FamilyQuestV2Activation =
  'disabled';

export interface SheetsFamilyQuestRepositoryV2Options {
  readonly transport: GoogleSheetsTransport;
  readonly spreadsheetId: string;
  readonly environment: 'staging' | 'production';
  readonly activation?: FamilyQuestV2Activation;
  readonly clock?: Clock;
  readonly serializer?: WriteSerializer;
}

export interface RuntimeBoundFamilyQuestRepositoryV2
  extends FamilyQuestRepository {
  readonly runtimeIdentity: FamilyQuestRuntimeIdentity;
}

type RawTables = Partial<Record<FamilyQuestV2SheetName, SheetCellValue[][]>>;
type PlannedWrites = Partial<
  Record<FamilyQuestV2SheetName, readonly (readonly SheetCellValue[])[]>
>;
type Decoder<T> = (row: readonly SheetCellValue[]) => T;

interface DurableOperation<T> {
  readonly currentRaw: RawTables;
  readonly journal: readonly DurableRequestRecord[];
  readonly actorKey: string;
  readonly idempotencyKey: string;
  readonly operation: string;
  readonly fingerprint: string;
  readonly createResult: () => {
    readonly result: T;
    readonly recordedAt: string;
  };
}

const V2_PRIMARY_KEYS: Readonly<Record<FamilyQuestV2SheetName, string>> = {
  Characters: 'id',
  Abilities: 'id',
  Quests: 'id',
  QuestProgress: 'id',
  QuestMilestones: 'id',
  Adventures: 'id',
  Inventory: 'id',
  Locations: 'id',
  Villains: 'id',
  Prompts: 'id',
  Campaign: 'id',
  Members: 'id',
  Invitations: 'id',
  Revisions: 'id',
  Requests: 'id',
  Assets: 'id',
  GuideBlocks: 'blockId',
  Meta: 'key',
  MutationJournal: 'requestKey',
};

function canonicalCell(value: SheetCellValue | undefined): string {
  if (value === undefined || value === null || value === '') {
    return '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    return String(value);
  }
  return value;
}

function rowWidth(sheet: FamilyQuestV2SheetName): number {
  return FAMILY_QUEST_V2_SHEET_HEADERS[sheet].length;
}

function primaryKeyIndex(sheet: FamilyQuestV2SheetName): number {
  const index = FAMILY_QUEST_V2_SHEET_HEADERS[sheet].indexOf(
    V2_PRIMARY_KEYS[sheet],
  );
  if (index === -1) {
    throw new DomainValidationError(
      `Family Quest v2 sheet ${sheet} is missing its primary key.`,
      { field: `${sheet}.headers` },
    );
  }
  return index;
}

function isBlankRow(row: readonly SheetCellValue[]): boolean {
  return row.every((cell) => cell === '');
}

function tableDimensions(rows: readonly (readonly SheetCellValue[])[]): {
  readonly rows: number;
  readonly columns: number;
} {
  let columns = 0;
  for (const row of rows) {
    columns = Math.max(columns, row.length);
  }
  return { rows: rows.length, columns };
}

function padRows(
  rows: readonly (readonly SheetCellValue[])[],
  minimumRows: number,
  minimumColumns: number,
): SheetCellValue[][] {
  const width = Math.max(minimumColumns, ...rows.map((row) => row.length));
  const padded = rows.map((row) => [
    ...row,
    ...new Array<SheetCellValue>(Math.max(0, width - row.length)).fill(''),
  ]);
  const blank = new Array<SheetCellValue>(width).fill('');
  while (padded.length < minimumRows) {
    padded.push([...blank]);
  }
  return padded;
}

function encodeFullTable(
  sheet: FamilyQuestV2SheetName,
  dataRows: readonly (readonly SheetCellValue[])[],
): SheetCellValue[][] {
  const width = rowWidth(sheet);
  return [
    [...FAMILY_QUEST_V2_SHEET_HEADERS[sheet]],
    ...dataRows.map((row) => [
      ...row.slice(0, width),
      ...new Array<SheetCellValue>(Math.max(0, width - row.length)).fill(''),
    ]),
  ];
}

function rowsEquivalent(
  left: readonly SheetCellValue[],
  right: readonly SheetCellValue[],
  width: number,
): boolean {
  if (
    left.length > width &&
    left.slice(width).some((cell) => cell !== '' && cell !== undefined)
  ) {
    return false;
  }
  for (let column = 0; column < width; column += 1) {
    if (canonicalCell(left[column]) !== canonicalCell(right[column])) {
      return false;
    }
  }
  return true;
}

function decodeRows<T>(
  rows: readonly (readonly SheetCellValue[])[] | undefined,
  decode: Decoder<T>,
): T[] {
  if (rows === undefined) {
    return [];
  }
  return rows
    .slice(1)
    .filter((row) => !isBlankRow(row))
    .map((row) => decode(row));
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

function errorField(error: unknown): string | undefined {
  if (
    error instanceof DomainValidationError &&
    typeof error.details?.['field'] === 'string'
  ) {
    return error.details['field'];
  }
  return undefined;
}

function fail(message: string, field: string): never {
  throw new DomainValidationError(message, { field });
}

function toQuestRevision(record: {
  readonly id: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly actorId: string;
  readonly occurredAt: string;
  readonly operation: string;
  readonly newVersion: number;
  readonly reason?: string;
  readonly idempotencyKey?: string;
  readonly schemaVersion?: number;
  readonly snapshot: Record<string, unknown> | null;
  readonly previousSnapshot: Record<string, unknown> | null;
}): QuestRevision {
  if (record.entityType !== 'quest' || record.schemaVersion === undefined) {
    fail('Revision is not a versioned quest revision.', 'revision.entityType');
  }
  if (record.snapshot === null) {
    fail('Revision snapshot is missing.', 'revision.snapshot');
  }
  return assertValidQuestRevision({
    id: record.id,
    schemaVersion: record.schemaVersion,
    questId: record.entityId,
    revision: record.newVersion,
    action: record.operation,
    actorMemberId: record.actorId,
    recordedAt: record.occurredAt,
    snapshot: record.snapshot,
    ...(record.reason === undefined ? {} : { reason: record.reason }),
    ...(record.previousSnapshot === null
      ? {}
      : { previousSnapshot: record.previousSnapshot }),
    ...(record.idempotencyKey === undefined
      ? {}
      : { idempotencyKey: record.idempotencyKey }),
  });
}

function invitationCoreMatches(
  existing: Invitation,
  planned: Invitation,
): boolean {
  return (
    existing.id === planned.id &&
    existing.recipientLabel === planned.recipientLabel &&
    existing.recipientIdentityProvider === planned.recipientIdentityProvider &&
    existing.recipientIdentitySubject === planned.recipientIdentitySubject &&
    existing.role === planned.role &&
    existing.tokenHash === planned.tokenHash &&
    existing.issuedByMemberId === planned.issuedByMemberId &&
    existing.issuedAt === planned.issuedAt &&
    existing.expiresAt === planned.expiresAt
  );
}

function canReplaceRowV2(
  sheet: FamilyQuestV2SheetName,
  existingRow: readonly SheetCellValue[],
  plannedRow: readonly SheetCellValue[],
): boolean {
  if (sheet === 'Quests') {
    const existing = decodeQuestRowV2(existingRow);
    const planned = decodeQuestRowV2(plannedRow);
    return existing.revision < planned.revision;
  }
  if (sheet === 'Invitations') {
    const existing = decodeInvitationRowV2(existingRow);
    const planned = decodeInvitationRowV2(plannedRow);
    return (
      existing.status === 'pending' &&
      planned.status !== 'pending' &&
      invitationCoreMatches(existing, planned)
    );
  }
  return false;
}

function buildUpdatedTable(
  sheet: FamilyQuestV2SheetName,
  plannedRows: readonly (readonly SheetCellValue[])[],
  currentTable: readonly (readonly SheetCellValue[])[] | undefined,
): SheetCellValue[][] {
  const keyIndex = primaryKeyIndex(sheet);
  const width = rowWidth(sheet);
  const dataRows = (currentTable ?? [])
    .slice(1)
    .filter((row) => !isBlankRow(row))
    .map((row) => [...row]);
  for (const plannedRow of plannedRows) {
    const key = canonicalCell(plannedRow[keyIndex]);
    if (key === '') {
      fail(
        `Family Quest v2 sheet ${sheet} planned row is missing its primary key.`,
        `${sheet}.${V2_PRIMARY_KEYS[sheet]}`,
      );
    }
    const index = dataRows.findIndex(
      (row) => canonicalCell(row[keyIndex]) === key,
    );
    if (index === -1) {
      dataRows.push([...plannedRow]);
      continue;
    }
    const existingRow = dataRows[index] as SheetCellValue[];
    if (rowsEquivalent(existingRow, plannedRow, width)) {
      dataRows[index] = [...plannedRow];
      continue;
    }
    if (!canReplaceRowV2(sheet, existingRow, plannedRow)) {
      fail(
        `Partial-write recovery conflict on sheet ${sheet} key ${key}.`,
        `${sheet}.row`,
      );
    }
    dataRows[index] = [...plannedRow];
  }
  return encodeFullTable(sheet, dataRows);
}

function ensureResultRecord(result: unknown): Record<string, unknown> {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    fail(
      'Mutation journal result must be an object.',
      'mutationJournal.result',
    );
  }
  return result as Record<string, unknown>;
}

function buildClaimPlannedWrites(result: unknown): PlannedWrites {
  const record = ensureResultRecord(result);
  const invitation = assertValidInvitation(record['invitation']);
  const member = assertValidMember(record['member']);
  if (
    invitation.status !== 'accepted' ||
    invitation.acceptedByMemberId === undefined ||
    invitation.acceptedByMemberId !== member.id
  ) {
    fail(
      'Pending claim result must reference an accepted invitation and claiming member.',
      'mutationJournal.result',
    );
  }
  const identity = assertVerifiedIdentity({
    provider: invitation.recipientIdentityProvider,
    subject: invitation.recipientIdentitySubject,
  });
  if (
    (member.identityProvider !== undefined &&
      member.identityProvider !== identity.provider) ||
    (member.identitySubject !== undefined &&
      member.identitySubject !== identity.subject)
  ) {
    fail(
      'Claiming member identity must match the invitation recipient identity.',
      'member.identitySubject',
    );
  }
  const claimedInvitation = assertValidInvitation({
    ...invitation,
    claimedAt: invitation.claimedAt ?? member.createdAt,
  });
  return {
    Invitations: [encodeInvitationRowV2(claimedInvitation)],
    Members: [encodeMemberRowV2({ member, identity })],
  };
}

function buildPlannedWritesV2(
  operation: string,
  result: unknown,
): PlannedWrites {
  switch (operation) {
    case 'transitionQuest': {
      const record = ensureResultRecord(result);
      const quest = assertValidQuest(record['quest']);
      const revision = assertValidQuestRevision(record['revision']);
      const progressEvent = assertValidProgressEvent(record['progressEvent']);
      if (
        revision.questId !== quest.id ||
        revision.revision !== quest.revision ||
        progressEvent.questId !== quest.id ||
        progressEvent.revision !== quest.revision
      ) {
        fail(
          'Pending quest transition result is internally inconsistent.',
          'mutationJournal.result',
        );
      }
      return {
        Quests: [encodeQuestRowV2(quest)],
        Revisions: [encodeQuestRevisionRowV2(revision)],
        QuestProgress: [encodeQuestProgressRowV2(progressEvent)],
      };
    }
    case 'createInvitation':
    case 'revokeInvitation': {
      const invitation = assertValidInvitation(result);
      return { Invitations: [encodeInvitationRowV2(invitation)] };
    }
    case 'claimInvitation':
      return buildClaimPlannedWrites(result);
    default:
      fail(
        `Unsupported Family Quest durable request operation: ${operation}`,
        'request.operation',
      );
  }
}

function toAssetMetadata(record: AssetRecordV2): AssetMetadata | null {
  if (
    record.ownerMemberId === undefined ||
    record.kind === undefined ||
    record.mediaType === undefined ||
    record.byteSize === undefined ||
    record.sha256 === undefined ||
    record.storageProvider === undefined ||
    record.visibility === undefined ||
    record.createdAt === undefined ||
    record.driveFileId === undefined
  ) {
    return null;
  }
  if (record.entityType !== undefined && record.entityType !== 'quest') {
    return null;
  }
  const questId =
    record.entityId === undefined ? null : parseQuestId(record.entityId);
  return assertValidAssetMetadata({
    id: record.id,
    questId,
    ownerMemberId: record.ownerMemberId,
    kind: record.kind,
    mediaType: record.mediaType,
    byteSize: record.byteSize,
    checksumSha256: record.sha256.toLowerCase(),
    storageProvider: record.storageProvider,
    storageKey: record.driveFileId,
    visibility: record.visibility,
    createdAt: record.createdAt,
  });
}

export class SheetsFamilyQuestRepositoryV2
  implements RuntimeBoundFamilyQuestRepositoryV2
{
  readonly runtimeIdentity: FamilyQuestRuntimeIdentity;
  readonly environment: 'staging' | 'production';
  readonly spreadsheetId: string;
  private readonly transport: GoogleSheetsTransport;
  private readonly clock: Clock;
  private readonly serializer?: WriteSerializer;

  constructor(options: SheetsFamilyQuestRepositoryV2Options) {
    if (options.activation !== 'enabled') {
      throw new AuthorizationError(
        'Family Quest v2 Sheets repository is disabled by default; explicit activation is required.',
      );
    }
    if (
      options.environment !== 'staging' &&
      options.environment !== 'production'
    ) {
      throw new DomainValidationError(
        'Family Quest repository environment must be staging or production.',
        { field: 'repository.environment' },
      );
    }
    if (
      typeof options.spreadsheetId !== 'string' ||
      options.spreadsheetId.trim() === ''
    ) {
      throw new DomainValidationError(
        'Family Quest repository requires a spreadsheet identifier.',
        { field: 'repository.spreadsheetId' },
      );
    }
    const transportEnvironment = (
      options.transport as { readonly environment?: unknown }
    ).environment;
    if (
      transportEnvironment !== undefined &&
      transportEnvironment !== options.environment
    ) {
      throw new DomainValidationError(
        'Family Quest repository environment does not match the transport.',
        { field: 'repository.environment' },
      );
    }
    this.transport = options.transport;
    this.spreadsheetId = options.spreadsheetId;
    this.environment = options.environment;
    this.runtimeIdentity = {
      environment: options.environment,
      spreadsheetId: options.spreadsheetId,
    };
    this.clock = options.clock ?? createSystemClock();
    this.serializer = options.serializer;
  }

  async listQuests(actor: AuthenticatedActor): Promise<readonly Quest[]> {
    const raw = await this.readRawTables(['Members', 'Quests']);
    this.authorizeActor(raw, actor);
    return decodeRows(raw.Quests, decodeQuestRowV2);
  }

  async getQuest(actor: AuthenticatedActor, questId: QuestId): Promise<Quest> {
    const raw = await this.readRawTables(['Members', 'Quests']);
    this.authorizeActor(raw, actor);
    const id = parseQuestId(questId);
    const quest = decodeRows(raw.Quests, decodeQuestRowV2).find(
      (candidate) => candidate.id === id,
    );
    if (quest === undefined) {
      throw new NotFoundError('quest', id);
    }
    return quest;
  }

  async listQuestRevisions(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly QuestRevision[]> {
    const id = parseQuestId(questId);
    const raw = await this.readRawTables(['Members', 'Quests', 'Revisions']);
    this.authorizeActor(raw, actor);
    this.assertQuestExists(raw, id);
    return decodeRows(raw.Revisions, decodeRevisionRowV2)
      .filter(
        (record) => record.entityType === 'quest' && record.entityId === id,
      )
      .map((record) => toQuestRevision(record));
  }

  async listProgressEvents(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly ProgressEvent[]> {
    const id = parseQuestId(questId);
    const raw = await this.readRawTables([
      'Members',
      'Quests',
      'QuestProgress',
    ]);
    this.authorizeActor(raw, actor);
    this.assertQuestExists(raw, id);
    return decodeRows(raw.QuestProgress, decodeQuestProgressRowV2).filter(
      (event) => event.questId === id,
    );
  }

  async listMembers(actor: AuthenticatedActor): Promise<readonly Member[]> {
    const raw = await this.readRawTables(['Members']);
    this.authorizeActor(raw, actor);
    return decodeRows(raw.Members, decodeMemberRowV2).map(
      (stored) => stored.member,
    );
  }

  async listCharacters(
    actor: AuthenticatedActor,
  ): Promise<readonly Character[]> {
    const raw = await this.readRawTables(['Members', 'Characters']);
    this.authorizeActor(raw, actor);
    return decodeRows(raw.Characters, decodeCharacterRowV2);
  }

  async listInvitations(
    actor: AuthenticatedActor,
  ): Promise<readonly Invitation[]> {
    const raw = await this.readRawTables(['Members', 'Invitations']);
    const member = this.authorizeActor(raw, actor);
    assertAdmin(member);
    return decodeRows(raw.Invitations, decodeInvitationRowV2);
  }

  async listAssets(
    actor: AuthenticatedActor,
  ): Promise<readonly AssetMetadata[]> {
    const raw = await this.readRawTables(['Members', 'Assets']);
    this.authorizeActor(raw, actor);
    return decodeRows(raw.Assets, decodeAssetRowV2)
      .map((record) => toAssetMetadata(record))
      .filter((asset): asset is AssetMetadata => asset !== null);
  }

  async resolveMemberByIdentity(
    identity: VerifiedIdentity,
  ): Promise<Member | null> {
    const validated = assertVerifiedIdentity(identity);
    const raw = await this.readRawTables(['Members']);
    const match = decodeRows(raw.Members, decodeMemberRowV2).find(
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
      await this.recoverPendingJournalEntries();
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
      const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
      const raw = await this.readRawTables([
        'Members',
        'Invitations',
        'MutationJournal',
      ]);
      const member = this.authorizeActor(raw, actor);
      assertAdmin(member);
      const invitations = decodeRows(raw.Invitations, decodeInvitationRowV2);
      const actorKey = requestActorMember(member.id);
      const fingerprint = sha256Hex(
        JSON.stringify({
          operation: 'createInvitation',
          actorMemberId: member.id,
          recipientLabel,
          recipientIdentityProvider,
          recipientIdentitySubject,
          role,
          expiresAt,
        }),
      );
      return this.executeDurable<Invitation>({
        currentRaw: raw,
        journal: decodeRows(raw.MutationJournal, decodeMutationJournalRowV2),
        actorKey,
        idempotencyKey,
        operation: 'createInvitation',
        fingerprint,
        createResult: () => {
          const issuedAt = this.clock.now();
          const invitation = assertValidInvitation({
            id: parseInvitationId(
              this.nextInvitationId(invitations.map((entry) => entry.id)),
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
      await this.recoverPendingJournalEntries();
      const invitationId = parseInvitationId(input.invitationId);
      const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
      const raw = await this.readRawTables([
        'Members',
        'Invitations',
        'MutationJournal',
      ]);
      const member = this.authorizeActor(raw, actor);
      assertAdmin(member);
      const invitations = decodeRows(raw.Invitations, decodeInvitationRowV2);
      const actorKey = requestActorMember(member.id);
      const fingerprint = sha256Hex(
        JSON.stringify({
          operation: 'revokeInvitation',
          actorMemberId: member.id,
          invitationId,
        }),
      );
      return this.executeDurable<Invitation>({
        currentRaw: raw,
        journal: decodeRows(raw.MutationJournal, decodeMutationJournalRowV2),
        actorKey,
        idempotencyKey,
        operation: 'revokeInvitation',
        fingerprint,
        createResult: () => {
          const existing = invitations.find(
            (invitation) => invitation.id === invitationId,
          );
          if (existing === undefined) {
            throw new NotFoundError('invitation', invitationId);
          }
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
            recordedAt: revoked.revokedAt as string,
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
      await this.recoverPendingJournalEntries();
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
      const raw = await this.readRawTables([
        'Members',
        'Invitations',
        'MutationJournal',
      ]);
      const storedMembers = decodeRows(raw.Members, decodeMemberRowV2);
      const invitations = decodeRows(raw.Invitations, decodeInvitationRowV2);
      const actorKey = requestActorIdentity(validatedIdentity);
      const fingerprint = sha256Hex(
        JSON.stringify({
          operation: 'claimInvitation',
          identity: validatedIdentity,
          invitationId,
          tokenHash,
          memberId,
          displayName,
        }),
      );
      return this.executeDurable<ClaimInvitationResult>({
        currentRaw: raw,
        journal: decodeRows(raw.MutationJournal, decodeMutationJournalRowV2),
        actorKey,
        idempotencyKey,
        operation: 'claimInvitation',
        fingerprint,
        createResult: () => {
          const existing = invitations.find(
            (invitation) => invitation.id === invitationId,
          );
          if (existing === undefined) {
            throw new NotFoundError('invitation', invitationId);
          }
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
          if (storedMembers.some((entry) => entry.member.id === memberId)) {
            throw new DomainValidationError('memberId already exists.', {
              field: 'memberId',
            });
          }
          if (
            storedMembers.some(
              (entry) =>
                entry.identity.provider === validatedIdentity.provider &&
                entry.identity.subject === validatedIdentity.subject,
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
            identityProvider: validatedIdentity.provider,
            identitySubject: validatedIdentity.subject,
          });
          const accepted = assertValidInvitation({
            ...existing,
            status: 'accepted',
            acceptedByMemberId: memberId,
            claimedAt: acceptedAt,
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
      await this.recoverPendingJournalEntries();
      const questId = parseQuestId(input.questId);
      const expectedRevision = assertPositiveInteger(
        input.expectedRevision,
        'expectedRevision',
      );
      const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
      const transition = assertValidQuestTransitionRequest(input.transition);
      const raw = await this.readRawTables([
        'Members',
        'Quests',
        'Revisions',
        'QuestProgress',
        'MutationJournal',
      ]);
      const member = this.authorizeActor(raw, actor);
      const quests = decodeRows(raw.Quests, decodeQuestRowV2);
      const actorKey = requestActorMember(member.id);
      const fingerprint = sha256Hex(
        JSON.stringify({
          operation: 'transitionQuest',
          actorMemberId: member.id,
          questId,
          expectedRevision,
          transition: normalizeQuestTransitionRequest(transition),
        }),
      );
      return this.executeDurable<QuestMutationResult>({
        currentRaw: raw,
        journal: decodeRows(raw.MutationJournal, decodeMutationJournalRowV2),
        actorKey,
        idempotencyKey,
        operation: 'transitionQuest',
        fingerprint,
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

  private nextInvitationId(existingIds: readonly string[]): string {
    let sequence = existingIds.length + 1;
    const existing = new Set(existingIds);
    while (existing.has(`invitation-synthetic-${sequence}`)) {
      sequence += 1;
    }
    return `invitation-synthetic-${sequence}`;
  }

  private async readRawTables(
    names: readonly FamilyQuestV2SheetName[],
  ): Promise<RawTables> {
    const requested: FamilyQuestV2SheetName[] = Array.from(
      new Set<FamilyQuestV2SheetName>(['Meta', ...names]),
    );
    const valueRanges = await this.transport.batchGetValues(
      this.spreadsheetId,
      requested,
    );
    const raw: RawTables = {};
    valueRanges.forEach((range, index) => {
      const name = requested[index];
      if (name !== undefined) {
        raw[name] = (range.values ?? []).map((row) => [...row]);
      }
    });
    for (const name of requested) {
      const rows = raw[name];
      if (rows === undefined || rows.length === 0) {
        fail(
          `Family Quest v2 sheet ${name} is missing headers.`,
          `${name}.headers`,
        );
      }
      assertFamilyQuestV2SheetHeader(name, rows[0]);
    }
    this.assertCurrentMeta(raw);
    return raw;
  }

  private assertCurrentMeta(raw: RawTables): void {
    const rows = raw.Meta;
    if (rows === undefined) {
      fail('Family Quest v2 schema is missing Meta.', 'Meta.missing');
    }
    const validated = validateFamilyQuestV2Table('Meta', rows);
    const values = new Map(
      (validated.rows as readonly { key: string; value: string }[]).map(
        (entry) => [entry.key, entry.value],
      ),
    );
    for (const key of [
      'schemaVersion',
      'layoutName',
      'schemaDigest',
      'initializedAt',
    ]) {
      if (!values.has(key)) {
        fail(`Meta is missing required key ${key}.`, `Meta.${key}`);
      }
    }
    if (values.get('schemaVersion') !== '2') {
      fail('Meta schemaVersion must be 2.', 'Meta.schemaVersion');
    }
    if (values.get('layoutName') !== 'family-quest') {
      fail('Meta layoutName must be family-quest.', 'Meta.layoutName');
    }
    if (!/^[a-f0-9]{64}$/.test(values.get('schemaDigest') ?? '')) {
      fail('Meta schemaDigest is invalid.', 'Meta.schemaDigest');
    }
    parseIsoDateTime(values.get('initializedAt'), 'Meta.initializedAt');
  }

  private authorizeActor(raw: RawTables, actor: AuthenticatedActor): Member {
    const stored = decodeRows(raw.Members, decodeMemberRowV2);
    const members = stored.map((entry) => entry.member);
    return assertActiveMember(members, actor);
  }

  private assertQuestExists(raw: RawTables, questId: QuestId): void {
    const exists = decodeRows(raw.Quests, decodeQuestRowV2).some(
      (quest) => quest.id === questId,
    );
    if (!exists) {
      throw new NotFoundError('quest', questId);
    }
  }

  private runSerialized<T>(operation: () => Promise<T>): Promise<T> {
    if (this.serializer === undefined) {
      throw new AuthorizationError(
        'Family Quest Sheets mutations require an explicit single-writer serializer.',
      );
    }
    return this.serializer.runExclusive(operation);
  }

  private async writeRawTables(
    updates: RawTables,
    currentRaw: RawTables,
  ): Promise<void> {
    const data: SheetsTransportDataUpdate[] = [];
    for (const sheet of Object.keys(updates) as FamilyQuestV2SheetName[]) {
      const fullTable = updates[sheet];
      if (fullTable === undefined) {
        continue;
      }
      const current = tableDimensions(currentRaw[sheet] ?? []);
      const width = Math.max(
        rowWidth(sheet),
        current.columns,
        ...fullTable.map((row) => row.length),
      );
      const values = padRows(
        fullTable,
        Math.max(current.rows, fullTable.length),
        width,
      );
      data.push({
        range: `${sheet}!A1`,
        majorDimension: 'ROWS',
        values,
      });
    }
    if (data.length > 0) {
      await this.transport.batchUpdateValues(this.spreadsheetId, data, 'RAW');
    }
  }

  private async writeJournalTable(
    journal: readonly DurableRequestRecord[],
    currentRaw: RawTables,
  ): Promise<void> {
    const table = encodeFullTable(
      'MutationJournal',
      journal.map((entry) => encodeMutationJournalRowV2(entry)),
    );
    await this.writeRawTables({ MutationJournal: table }, currentRaw);
  }

  private async applyPlannedWrites(
    planned: PlannedWrites,
    currentRaw: RawTables,
  ): Promise<void> {
    const updates: RawTables = {};
    for (const sheet of Object.keys(planned) as FamilyQuestV2SheetName[]) {
      const plannedRows = planned[sheet];
      if (plannedRows === undefined) {
        continue;
      }
      updates[sheet] = buildUpdatedTable(sheet, plannedRows, currentRaw[sheet]);
    }
    await this.writeRawTables(updates, currentRaw);
  }

  private async recoverPendingJournalEntries(): Promise<void> {
    const raw = await this.readRawTables([
      'Members',
      'Invitations',
      'Quests',
      'Revisions',
      'QuestProgress',
      'MutationJournal',
    ]);
    const journal = decodeRows(raw.MutationJournal, decodeMutationJournalRowV2);
    const pending = journal.filter((entry) => entry.status === 'pending');
    if (pending.length === 0) {
      return;
    }
    const working: RawTables = {};
    for (const sheet of [
      'Members',
      'Invitations',
      'Quests',
      'Revisions',
      'QuestProgress',
      'MutationJournal',
    ] as const) {
      working[sheet] = (raw[sheet] ?? []).map((row) => [...row]);
    }
    const touched = new Set<FamilyQuestV2SheetName>();
    let updatedJournal = [...journal];
    for (const entry of pending) {
      const planned = buildPlannedWritesV2(entry.operation, entry.result);
      for (const sheet of Object.keys(planned) as FamilyQuestV2SheetName[]) {
        const plannedRows = planned[sheet];
        if (plannedRows === undefined) {
          continue;
        }
        working[sheet] = buildUpdatedTable(sheet, plannedRows, working[sheet]);
        touched.add(sheet);
      }
      updatedJournal = updatedJournal.map((candidate) =>
        candidate.requestKey === entry.requestKey
          ? {
              ...candidate,
              status: 'completed' as const,
              updatedAt: parseIsoDateTime(this.clock.now(), 'clock.now'),
            }
          : candidate,
      );
    }
    const entityUpdates: RawTables = {};
    for (const sheet of touched) {
      entityUpdates[sheet] = working[sheet];
    }
    await this.writeRawTables(entityUpdates, raw);
    await this.writeJournalTable(updatedJournal, raw);
  }

  private async executeDurable<T>(operation: DurableOperation<T>): Promise<T> {
    const requestKey = buildRequestKey(
      operation.actorKey,
      operation.idempotencyKey,
    );
    const existing = operation.journal.find(
      (entry) => entry.requestKey === requestKey,
    );
    if (existing !== undefined) {
      if (existing.fingerprint !== operation.fingerprint) {
        throw new IdempotencyConflictError();
      }
      if (existing.status !== 'completed') {
        fail(
          'Pending mutation journal record could not be recovered.',
          'mutationJournal.status',
        );
      }
      buildPlannedWritesV2(existing.operation, existing.result);
      return existing.result as T;
    }
    const { result, recordedAt } = operation.createResult();
    const recordedAtValue = parseIsoDateTime(recordedAt, 'clock.now');
    const planned = buildPlannedWritesV2(operation.operation, result);
    const pending: DurableRequestRecord = {
      requestKey,
      actorKey: operation.actorKey,
      idempotencyKey: operation.idempotencyKey,
      operation: operation.operation,
      fingerprint: operation.fingerprint,
      status: 'pending',
      createdAt: recordedAtValue,
      updatedAt: recordedAtValue,
      result,
    };
    await this.writeJournalTable(
      [...operation.journal, pending],
      operation.currentRaw,
    );
    await this.applyPlannedWrites(planned, operation.currentRaw);
    const completed: DurableRequestRecord = {
      ...pending,
      status: 'completed',
      updatedAt: parseIsoDateTime(this.clock.now(), 'clock.now'),
    };
    await this.writeJournalTable(
      [...operation.journal, completed],
      operation.currentRaw,
    );
    return result;
  }
}
