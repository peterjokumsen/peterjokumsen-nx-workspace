import {
  ASSET_STORAGE_PROVIDERS,
  DomainValidationError,
  IDENTITY_PROVIDERS,
  PROGRESS_EVENT_TYPES,
  PROMPT_STYLES,
  QUEST_STATUSES,
  assertEnum,
  assertPositiveInteger,
  assertRecord,
  assertText,
  assertValidAssetMetadata,
  assertValidCharacter,
  assertValidEditorialRequest,
  assertValidInvitation,
  assertValidMember,
  assertValidProgressEvent,
  assertValidQuest,
  assertValidQuestRevision,
  assertVerifiedIdentity,
  parseIdempotencyKey,
  parseIsoDate,
  parseIsoDateTime,
  type Ability,
  type Adventure,
  type AssetMetadata,
  type AssetStorageProvider,
  type Campaign,
  type Character,
  type CharacterId,
  type EditorialRequest,
  type GuideBlock,
  type InventoryItem,
  type Invitation,
  type InvitationId,
  type IsoDate,
  type IsoDateTime,
  type Location,
  type Member,
  type MemberId,
  type ProgressEvent,
  type ProgressEventId,
  type ProgressEventType,
  type Prompt,
  type Quest,
  type QuestId,
  type QuestMilestone,
  type QuestRevision,
  type QuestStatus,
  type RevisionId,
  type VerifiedIdentity,
  type Villain,
} from '@peterjokumsen/family-quest/domain';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_HEADERS,
  type FamilyQuestSheetName,
  type FamilyQuestV2SheetName,
} from './schema';
import type { SheetCellValue } from './transport';

export function encodeEntityTable(
  name: FamilyQuestSheetName,
  rows: readonly (readonly string[])[],
): string[][] {
  return [
    [...FAMILY_QUEST_SHEET_HEADERS[name]],
    ...rows.map((row) => [...row]),
  ];
}

export function decodeEntityRows<T>(
  rows: readonly (readonly string[])[],
  decode: (row: readonly string[]) => T,
): T[] {
  return rows
    .slice(1)
    .filter((row) => row.some((cell) => cell !== ''))
    .map((row) => decode(row));
}

const MAX_SHEET_TEXT_LENGTH = 50000;
const MAX_SHEET_JSON_LENGTH = 100000;
const V2_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function normalizeV2Row(
  sheet: FamilyQuestV2SheetName,
  row: readonly SheetCellValue[],
): SheetCellValue[] {
  const width = FAMILY_QUEST_V2_SHEET_HEADERS[sheet].length;
  if (row.length > width) {
    throw new DomainValidationError(
      `Family Quest v2 sheet ${sheet} row has too many columns.`,
      { field: `${sheet}.row` },
    );
  }
  for (const cell of row) {
    if (
      typeof cell !== 'string' &&
      typeof cell !== 'boolean' &&
      !(typeof cell === 'number' && Number.isFinite(cell))
    ) {
      throw new DomainValidationError(
        `Family Quest v2 sheet ${sheet} cells must be strings, finite numbers, or booleans.`,
        { field: `${sheet}.row` },
      );
    }
  }
  return [...row, ...new Array<SheetCellValue>(width - row.length).fill('')];
}

export function parseV2Id<T extends string>(
  value: unknown,
  prefix: string,
  field: string,
): T {
  if (typeof value !== 'string' || value.length === 0 || value.length > 80) {
    throw new DomainValidationError(
      `${field} must be between 1 and 80 characters.`,
      { field },
    );
  }
  if (
    !V2_ID_PATTERN.test(value) ||
    !value.startsWith(`${prefix}-`) ||
    value.slice(prefix.length + 1).length === 0
  ) {
    throw new DomainValidationError(
      `${field} must be a ${prefix}-* stable lowercase identifier.`,
      { field },
    );
  }
  return value as T;
}

export function parseV2OptionalId<T extends string>(
  value: unknown,
  prefix: string,
  field: string,
): T | undefined {
  return value === '' ? undefined : parseV2Id<T>(value, prefix, field);
}

export function parseV2RequiredText(
  value: unknown,
  field: string,
  maxLength = MAX_SHEET_TEXT_LENGTH,
): string {
  return assertText(value, field, 1, maxLength);
}

export function parseV2OptionalText(
  value: unknown,
  field: string,
  maxLength = MAX_SHEET_TEXT_LENGTH,
): string | undefined {
  return value === '' ? undefined : assertText(value, field, 1, maxLength);
}

export function parseV2Boolean(value: unknown, field: string): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  throw new DomainValidationError(
    `${field} must be a boolean or canonical 'true'/'false' string.`,
    { field },
  );
}

export function parseV2Integer(
  value: unknown,
  field: string,
  minimum: number,
): number {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < minimum) {
      throw new DomainValidationError(
        `${field} must be a safe integer >= ${minimum}.`,
        { field },
      );
    }
    return value;
  }
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)$/.test(value)) {
    throw new DomainValidationError(
      `${field} must be a canonical non-negative integer or safe integer.`,
      { field },
    );
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new DomainValidationError(
      `${field} must be an integer >= ${minimum}.`,
      { field },
    );
  }
  return parsed;
}

export function parseV2OptionalInteger(
  value: unknown,
  field: string,
  minimum: number,
): number | undefined {
  return value === '' ? undefined : parseV2Integer(value, field, minimum);
}

export function parseV2Date(value: unknown, field: string): IsoDate {
  return parseIsoDate(value, field);
}

export function parseV2OptionalDate(
  value: unknown,
  field: string,
): IsoDate | undefined {
  return value === '' ? undefined : parseIsoDate(value, field);
}

export function parseV2DateTime(value: unknown, field: string): IsoDateTime {
  return parseIsoDateTime(value, field);
}

export function parseV2OptionalDateTime(
  value: unknown,
  field: string,
): IsoDateTime | undefined {
  return value === '' ? undefined : parseIsoDateTime(value, field);
}

export function parseV2Json(value: unknown, field: string): unknown {
  if (typeof value !== 'string') {
    throw new DomainValidationError(`${field} must contain JSON text.`, {
      field,
    });
  }
  if (value.length > MAX_SHEET_JSON_LENGTH) {
    throw new DomainValidationError(`${field} is too large.`, { field });
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new DomainValidationError(`${field} must contain valid JSON.`, {
      field,
    });
  }
}

export function parseV2JsonObjectOrNull(
  value: unknown,
  field: string,
): Record<string, unknown> | null {
  if (value === '') {
    return null;
  }
  const parsed = parseV2Json(value, field);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new DomainValidationError(`${field} must be a JSON object or null.`, {
      field,
    });
  }
  return parsed as Record<string, unknown>;
}

export function parseV2JsonObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
  const parsed = parseV2Json(value, field);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new DomainValidationError(`${field} must be a JSON object.`, {
      field,
    });
  }
  return parsed as Record<string, unknown>;
}

export function parseV2JsonArray(value: unknown, field: string): unknown[] {
  if (value === '') {
    throw new DomainValidationError(`${field} must be a JSON array.`, {
      field,
    });
  }
  const parsed = parseV2Json(value, field);
  if (!Array.isArray(parsed)) {
    throw new DomainValidationError(`${field} must be a JSON array.`, {
      field,
    });
  }
  return parsed;
}

function encodeV2Json(value: unknown): string {
  return value === null || value === undefined ? '' : JSON.stringify(value);
}

export interface StoredMember {
  readonly member: Member;
  readonly identity: VerifiedIdentity;
  readonly identityProviderSubject?: string;
}

export function encodeMemberRow(value: StoredMember): string[] {
  return [
    value.member.id,
    value.member.displayName,
    value.member.role,
    value.member.status,
    value.member.createdAt,
    value.identity.provider,
    value.identity.subject,
  ];
}

export function decodeMemberRow(row: readonly string[]): StoredMember {
  const member = assertValidMember({
    id: row[0],
    displayName: row[1],
    role: row[2],
    status: row[3],
    createdAt: row[4],
  });
  const identity = assertVerifiedIdentity({
    provider: row[5],
    subject: row[6],
  });
  return { member, identity };
}

export function encodeMemberRowV2(value: StoredMember): string[] {
  const member = assertValidMember(value.member);
  const identity = assertVerifiedIdentity(value.identity);
  if (
    member.identityProvider !== undefined &&
    (member.identityProvider !== identity.provider ||
      member.identitySubject !== identity.subject)
  ) {
    throw new DomainValidationError(
      'member identity fields must match the verified identity binding.',
      { field: 'member.identityProvider' },
    );
  }
  const legacy =
    value.identityProviderSubject === undefined
      ? ''
      : parseV2RequiredText(
          value.identityProviderSubject,
          'member.identityProviderSubject',
          400,
        );
  return [
    member.id,
    legacy,
    member.displayName,
    member.role,
    member.status,
    member.createdAt,
    member.updatedAt ?? '',
    identity.provider,
    identity.subject,
  ];
}

export function decodeMemberRowV2(
  row: readonly SheetCellValue[],
): StoredMember {
  const r = normalizeV2Row('Members', row);
  const legacy = parseV2OptionalText(
    r[1],
    'member.identityProviderSubject',
    400,
  );
  const identity = assertVerifiedIdentity({
    provider: assertEnum(r[7], IDENTITY_PROVIDERS, 'member.identityProvider'),
    subject: parseV2RequiredText(r[8], 'member.identitySubject', 160),
  });
  const member = assertValidMember({
    id: parseV2Id<MemberId>(r[0], 'member', 'member.id'),
    displayName: parseV2RequiredText(r[2], 'member.displayName', 80),
    role: r[3],
    status: r[4],
    createdAt: parseV2DateTime(r[5], 'member.createdAt'),
    ...(r[6] === ''
      ? {}
      : { updatedAt: parseV2DateTime(r[6], 'member.updatedAt') }),
    identityProvider: identity.provider,
    identitySubject: identity.subject,
  });
  return {
    member,
    identity,
    ...(legacy === undefined ? {} : { identityProviderSubject: legacy }),
  };
}

export function encodeCharacterRow(character: Character): string[] {
  return [
    character.id,
    character.memberId ?? '',
    character.name,
    character.title,
  ];
}

export function decodeCharacterRow(row: readonly string[]): Character {
  return assertValidCharacter({
    id: row[0],
    memberId: row[1] === '' ? null : (row[1] as MemberId),
    name: row[2],
    title: row[3],
  });
}

export function encodeCharacterRowV2(character: Character): string[] {
  const validated = assertValidCharacter(character);
  if (validated.revision === undefined) {
    throw new DomainValidationError(
      'character.revision is required for a v2 row.',
      { field: 'character.revision' },
    );
  }
  return [
    validated.id,
    validated.name,
    validated.title,
    validated.characterClass ?? '',
    validated.summary ?? '',
    validated.signatureAbility ?? '',
    validated.equipment ?? '',
    validated.comicWeakness ?? '',
    validated.visualContinuity ?? '',
    validated.personalQuest ?? '',
    validated.canonStatus ?? '',
    String(assertPositiveInteger(validated.revision, 'character.revision')),
    validated.updatedAt ?? '',
    validated.sourceBlockId ?? '',
    validated.memberId ?? '',
  ];
}

export function decodeCharacterRowV2(
  row: readonly SheetCellValue[],
): Character {
  const r = normalizeV2Row('Characters', row);
  const memberId = parseV2OptionalId<MemberId>(
    r[14],
    'member',
    'character.memberId',
  );
  return assertValidCharacter({
    id: parseV2Id<CharacterId>(r[0], 'character', 'character.id'),
    memberId: memberId ?? null,
    name: parseV2RequiredText(r[1], 'character.name', 80),
    title: parseV2RequiredText(r[2], 'character.title', 80),
    ...(r[3] === ''
      ? {}
      : { characterClass: parseV2RequiredText(r[3], 'character.class') }),
    ...(r[4] === ''
      ? {}
      : { summary: parseV2RequiredText(r[4], 'character.summary') }),
    ...(r[5] === ''
      ? {}
      : {
          signatureAbility: parseV2RequiredText(
            r[5],
            'character.signatureAbility',
          ),
        }),
    ...(r[6] === ''
      ? {}
      : { equipment: parseV2RequiredText(r[6], 'character.equipment') }),
    ...(r[7] === ''
      ? {}
      : {
          comicWeakness: parseV2RequiredText(r[7], 'character.comicWeakness'),
        }),
    ...(r[8] === ''
      ? {}
      : {
          visualContinuity: parseV2RequiredText(
            r[8],
            'character.visualContinuity',
          ),
        }),
    ...(r[9] === ''
      ? {}
      : {
          personalQuest: parseV2RequiredText(r[9], 'character.personalQuest'),
        }),
    ...(r[10] === ''
      ? {}
      : { canonStatus: parseV2RequiredText(r[10], 'character.canonStatus') }),
    revision: parseV2Integer(r[11], 'character.revision', 1),
    ...(r[12] === ''
      ? {}
      : { updatedAt: parseV2DateTime(r[12], 'character.updatedAt') }),
    ...(r[13] === ''
      ? {}
      : {
          sourceBlockId: parseV2RequiredText(r[13], 'character.sourceBlockId'),
        }),
  });
}

export function encodeQuestRowV2(quest: Quest): string[] {
  const validated = assertValidQuest(quest);
  return [
    validated.id,
    validated.title,
    validated.objective ?? '',
    validated.description,
    validated.dueDate ?? '',
    validated.status,
    validated.reward ?? '',
    validated.completedDate ?? '',
    validated.completedByMemberId ?? '',
    String(assertPositiveInteger(validated.revision, 'quest.revision')),
    validated.updatedAt,
    validated.sourceBlockId ?? '',
    validated.sourceNote ?? '',
    validated.createdAt,
    validated.createdByMemberId,
    encodeV2Json(validated.completion),
    JSON.stringify(validated.completionHistory),
    encodeV2Json(validated.dispute),
    encodeV2Json(validated.disputeResolution),
  ];
}

export function decodeQuestRowV2(row: readonly SheetCellValue[]): Quest {
  const r = normalizeV2Row('Quests', row);
  const completion = parseV2JsonObjectOrNull(r[15], 'quest.completion');
  const completionHistory = parseV2JsonArray(r[16], 'quest.completionHistory');
  const dispute = parseV2JsonObjectOrNull(r[17], 'quest.dispute');
  const disputeResolution = parseV2JsonObjectOrNull(
    r[18],
    'quest.disputeResolution',
  );
  return assertValidQuest({
    id: parseV2Id<QuestId>(r[0], 'quest', 'quest.id'),
    title: parseV2RequiredText(r[1], 'quest.title', 120),
    ...(r[2] === ''
      ? {}
      : { objective: parseV2RequiredText(r[2], 'quest.objective', 2000) }),
    description: parseV2RequiredText(r[3], 'quest.description', 2000),
    ...(r[4] === '' ? {} : { dueDate: parseV2Date(r[4], 'quest.dueDate') }),
    status: r[5],
    ...(r[6] === ''
      ? {}
      : { reward: parseV2RequiredText(r[6], 'quest.reward', 2000) }),
    ...(r[7] === ''
      ? {}
      : { completedDate: parseV2Date(r[7], 'quest.completedDate') }),
    ...(r[8] === ''
      ? {}
      : {
          completedByMemberId: parseV2Id<MemberId>(
            r[8],
            'member',
            'quest.completedByMemberId',
          ),
        }),
    revision: parseV2Integer(r[9], 'quest.revision', 1),
    updatedAt: parseV2DateTime(r[10], 'quest.updatedAt'),
    ...(r[11] === ''
      ? {}
      : {
          sourceBlockId: parseV2RequiredText(r[11], 'quest.sourceBlockId', 200),
        }),
    ...(r[12] === ''
      ? {}
      : { sourceNote: parseV2RequiredText(r[12], 'quest.sourceNote', 2000) }),
    createdAt: parseV2DateTime(r[13], 'quest.createdAt'),
    createdByMemberId: parseV2Id<MemberId>(
      r[14],
      'member',
      'quest.createdByMemberId',
    ),
    completion,
    completionHistory,
    dispute,
    disputeResolution,
  });
}

export interface RevisionRecordV2 {
  readonly id: RevisionId;
  readonly entityType: string;
  readonly entityId: string;
  readonly actorId: MemberId;
  readonly occurredAt: IsoDateTime;
  readonly operation: string;
  readonly previousVersion?: number;
  readonly newVersion: number;
  readonly reason?: string;
  readonly idempotencyKey?: string;
  readonly schemaVersion?: number;
  readonly snapshot: Record<string, unknown> | null;
  readonly previousSnapshot: Record<string, unknown> | null;
}

function encodeV2Snapshot(
  value: Record<string, unknown> | null,
  field: string,
): string {
  if (value === null) {
    return '';
  }
  const parsed = parseV2JsonObject(JSON.stringify(value), field);
  return JSON.stringify(parsed);
}

export function encodeRevisionRowV2(record: RevisionRecordV2): string[] {
  const id = parseV2Id<RevisionId>(record.id, 'revision', 'revision.id');
  const entityType = parseV2RequiredText(
    record.entityType,
    'revision.entityType',
    200,
  );
  const entityId = parseV2RequiredText(
    record.entityId,
    'revision.entityId',
    200,
  );
  const actorId = parseV2Id<MemberId>(
    record.actorId,
    'member',
    'revision.actorId',
  );
  const occurredAt = parseV2DateTime(record.occurredAt, 'revision.occurredAt');
  const operation = parseV2RequiredText(
    record.operation,
    'revision.operation',
    200,
  );
  const previousVersion =
    record.previousVersion === undefined
      ? ''
      : String(
          parseV2Integer(
            String(record.previousVersion),
            'revision.previousVersion',
            0,
          ),
        );
  const newVersion = parseV2Integer(
    String(record.newVersion),
    'revision.newVersion',
    1,
  );
  const reason =
    record.reason === undefined
      ? ''
      : parseV2RequiredText(record.reason, 'revision.reason', 1000);
  const idempotencyKey =
    record.idempotencyKey === undefined
      ? ''
      : String(parseIdempotencyKey(record.idempotencyKey));
  const schemaVersion =
    record.schemaVersion === undefined
      ? ''
      : String(
          parseV2Integer(
            String(record.schemaVersion),
            'revision.schemaVersion',
            1,
          ),
        );
  return [
    id,
    entityType,
    entityId,
    actorId,
    occurredAt,
    operation,
    previousVersion,
    String(newVersion),
    reason,
    idempotencyKey,
    schemaVersion,
    encodeV2Snapshot(record.snapshot, 'revision.snapshot'),
    encodeV2Snapshot(record.previousSnapshot, 'revision.previousSnapshot'),
  ];
}

export function decodeRevisionRowV2(
  row: readonly SheetCellValue[],
): RevisionRecordV2 {
  const r = normalizeV2Row('Revisions', row);
  const reason = parseV2OptionalText(r[8], 'revision.reason', 1000);
  const idempotencyKey =
    r[9] === '' ? undefined : String(parseIdempotencyKey(r[9]));
  const schemaVersion = parseV2OptionalInteger(
    r[10],
    'revision.schemaVersion',
    1,
  );
  const previousVersion = parseV2OptionalInteger(
    r[6],
    'revision.previousVersion',
    0,
  );
  return {
    id: parseV2Id<RevisionId>(r[0], 'revision', 'revision.id'),
    entityType: parseV2RequiredText(r[1], 'revision.entityType', 200),
    entityId: parseV2RequiredText(r[2], 'revision.entityId', 200),
    actorId: parseV2Id<MemberId>(r[3], 'member', 'revision.actorId'),
    occurredAt: parseV2DateTime(r[4], 'revision.occurredAt'),
    operation: parseV2RequiredText(r[5], 'revision.operation', 200),
    ...(previousVersion === undefined ? {} : { previousVersion }),
    newVersion: parseV2Integer(r[7], 'revision.newVersion', 1),
    ...(reason === undefined ? {} : { reason }),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    ...(schemaVersion === undefined ? {} : { schemaVersion }),
    snapshot: parseV2JsonObjectOrNull(r[11], 'revision.snapshot'),
    previousSnapshot: parseV2JsonObjectOrNull(
      r[12],
      'revision.previousSnapshot',
    ),
  };
}

export function encodeQuestRevisionRowV2(revision: QuestRevision): string[] {
  const validated = assertValidQuestRevision(revision);
  return encodeRevisionRowV2({
    id: validated.id,
    entityType: 'quest',
    entityId: validated.questId,
    actorId: validated.actorMemberId,
    occurredAt: validated.recordedAt,
    operation: validated.action,
    newVersion: validated.revision,
    ...(validated.reason === undefined ? {} : { reason: validated.reason }),
    ...(validated.idempotencyKey === undefined
      ? {}
      : { idempotencyKey: validated.idempotencyKey }),
    schemaVersion: validated.schemaVersion,
    snapshot: validated.snapshot as unknown as Record<string, unknown>,
    previousSnapshot:
      (validated.previousSnapshot as unknown as Record<
        string,
        unknown
      > | null) ?? null,
  });
}

export function toQuestRevisionFromRecord(
  record: RevisionRecordV2,
): QuestRevision {
  if (record.entityType !== 'quest') {
    throw new DomainValidationError(
      'revision.entityType must be quest for a QuestRevision.',
      { field: 'revision.entityType' },
    );
  }
  if (record.schemaVersion === undefined) {
    throw new DomainValidationError(
      'revision.schemaVersion is required for a quest revision.',
      { field: 'revision.schemaVersion' },
    );
  }
  if (record.snapshot === null) {
    throw new DomainValidationError(
      'revision.snapshot is required for a quest revision.',
      { field: 'revision.snapshot' },
    );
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

export function decodeQuestRevisionRowV2(
  row: readonly SheetCellValue[],
): QuestRevision {
  return toQuestRevisionFromRecord(decodeRevisionRowV2(row));
}

function parseJsonCell(value: string, field: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new DomainValidationError(`${field} must contain valid JSON.`, {
      field,
    });
  }
}

function encodeOptionalJson(value: unknown): string {
  return value === null ? '' : JSON.stringify(value);
}

function decodeOptionalJson(value: string, field: string): unknown {
  return value === '' ? null : parseJsonCell(value, field);
}

export function encodeQuestRow(quest: Quest): string[] {
  return [
    quest.id,
    quest.title,
    quest.description,
    quest.status,
    String(quest.revision),
    quest.createdAt,
    quest.updatedAt,
    quest.createdByMemberId,
    encodeOptionalJson(quest.completion),
    JSON.stringify(quest.completionHistory),
    encodeOptionalJson(quest.dispute),
    encodeOptionalJson(quest.disputeResolution),
  ];
}

export function decodeQuestRow(row: readonly string[]): Quest {
  return assertValidQuest({
    id: row[0],
    title: row[1],
    description: row[2],
    status: row[3],
    revision: Number(row[4]),
    createdAt: row[5],
    updatedAt: row[6],
    createdByMemberId: row[7],
    completion: decodeOptionalJson(row[8] as string, 'quest.completion'),
    completionHistory: parseJsonCell(
      row[9] as string,
      'quest.completionHistory',
    ),
    dispute: decodeOptionalJson(row[10] as string, 'quest.dispute'),
    disputeResolution: decodeOptionalJson(
      row[11] as string,
      'quest.disputeResolution',
    ),
  });
}

export function encodeProgressEventRow(event: ProgressEvent): string[] {
  return [
    event.id,
    event.questId,
    String(event.revision),
    event.type,
    event.actorMemberId,
    event.occurredAt,
    event.note ?? '',
  ];
}

export function decodeProgressEventRow(row: readonly string[]): ProgressEvent {
  return assertValidProgressEvent({
    id: row[0],
    questId: row[1],
    revision: Number(row[2]),
    type: row[3],
    actorMemberId: row[4],
    occurredAt: row[5],
    ...(row[6] === '' ? {} : { note: row[6] }),
  });
}

const PROGRESS_STATUS_TRANSITIONS: Readonly<
  Record<ProgressEventType, readonly [QuestStatus, QuestStatus]>
> = {
  started: ['open', 'in-progress'],
  completed: ['in-progress', 'completed'],
  disputed: ['completed', 'disputed'],
  'dispute-resolved': ['disputed', 'completed'],
  reopened: ['disputed', 'open'],
};

function assertProgressTransition(
  type: ProgressEventType,
  previousStatus: QuestStatus,
  newStatus: QuestStatus,
  fieldPrefix: string,
): void {
  const [expectedPrevious, expectedNew] = PROGRESS_STATUS_TRANSITIONS[type];
  if (previousStatus !== expectedPrevious || newStatus !== expectedNew) {
    throw new DomainValidationError(
      `${fieldPrefix} statuses must describe a ${type} transition (${expectedPrevious} -> ${expectedNew}).`,
      { field: `${fieldPrefix}.newStatus` },
    );
  }
}

export function encodeQuestProgressRowV2(event: ProgressEvent): string[] {
  const validated = assertValidProgressEvent(event);
  if (
    validated.previousStatus === undefined ||
    validated.newStatus === undefined
  ) {
    throw new DomainValidationError(
      'progressEvent.previousStatus and newStatus are required for a v2 row.',
      { field: 'progressEvent.previousStatus' },
    );
  }
  assertProgressTransition(
    validated.type,
    validated.previousStatus,
    validated.newStatus,
    'progressEvent',
  );
  const relatedEventId =
    validated.relatedEventId === undefined
      ? ''
      : parseV2Id<ProgressEventId>(
          validated.relatedEventId,
          'progress',
          'progressEvent.relatedEventId',
        );
  return [
    parseV2Id<ProgressEventId>(validated.id, 'progress', 'progressEvent.id'),
    parseV2Id<QuestId>(validated.questId, 'quest', 'progressEvent.questId'),
    validated.type,
    parseV2Id<MemberId>(
      validated.actorMemberId,
      'member',
      'progressEvent.actorMemberId',
    ),
    parseV2DateTime(validated.occurredAt, 'progressEvent.occurredAt'),
    validated.previousStatus,
    validated.newStatus,
    validated.reason ?? '',
    relatedEventId,
    String(
      parseV2Integer(String(validated.revision), 'progressEvent.revision', 1),
    ),
    validated.sourceBlockId ?? '',
    validated.note ?? '',
  ];
}

export function decodeQuestProgressRowV2(
  row: readonly SheetCellValue[],
): ProgressEvent {
  const r = normalizeV2Row('QuestProgress', row);
  const eventType = assertEnum(
    r[2],
    PROGRESS_EVENT_TYPES,
    'progressEvent.type',
  );
  const previousStatus = assertEnum(
    r[5],
    QUEST_STATUSES,
    'progressEvent.previousStatus',
  );
  const newStatus = assertEnum(r[6], QUEST_STATUSES, 'progressEvent.newStatus');
  assertProgressTransition(
    eventType,
    previousStatus,
    newStatus,
    'progressEvent',
  );
  const reason = parseV2OptionalText(r[7], 'progressEvent.reason', 1000);
  const relatedEventId = parseV2OptionalId<ProgressEventId>(
    r[8],
    'progress',
    'progressEvent.relatedEventId',
  );
  const sourceBlockId = parseV2OptionalText(
    r[10],
    'progressEvent.sourceBlockId',
    200,
  );
  const note = parseV2OptionalText(r[11], 'progressEvent.note', 2000);
  return assertValidProgressEvent({
    id: parseV2Id<ProgressEventId>(r[0], 'progress', 'progressEvent.id'),
    questId: parseV2Id<QuestId>(r[1], 'quest', 'progressEvent.questId'),
    revision: parseV2Integer(r[9], 'progressEvent.revision', 1),
    type: eventType,
    actorMemberId: parseV2Id<MemberId>(r[3], 'member', 'progressEvent.actorId'),
    occurredAt: parseV2DateTime(r[4], 'progressEvent.occurredAt'),
    previousStatus,
    newStatus,
    ...(reason === undefined ? {} : { reason }),
    ...(relatedEventId === undefined ? {} : { relatedEventId }),
    ...(sourceBlockId === undefined ? {} : { sourceBlockId }),
    ...(note === undefined ? {} : { note }),
  });
}

export function encodeQuestRevisionRow(revision: QuestRevision): string[] {
  return [
    revision.id,
    String(revision.schemaVersion),
    revision.questId,
    String(revision.revision),
    revision.action,
    revision.actorMemberId,
    revision.recordedAt,
    JSON.stringify(revision.snapshot),
  ];
}

export function decodeQuestRevisionRow(row: readonly string[]): QuestRevision {
  return assertValidQuestRevision({
    id: row[0],
    schemaVersion: Number(row[1]),
    questId: row[2],
    revision: Number(row[3]),
    action: row[4],
    actorMemberId: row[5],
    recordedAt: row[6],
    snapshot: parseJsonCell(row[7] as string, 'revision.snapshot'),
  });
}

export function encodeInvitationRow(invitation: Invitation): string[] {
  return [
    invitation.id,
    invitation.recipientLabel ?? '',
    invitation.recipientIdentityProvider,
    invitation.recipientIdentitySubject,
    invitation.role,
    invitation.tokenHash,
    invitation.issuedByMemberId,
    invitation.issuedAt,
    invitation.expiresAt,
    invitation.status,
    invitation.acceptedByMemberId ?? '',
    invitation.revokedAt ?? '',
  ];
}

export function decodeInvitationRow(row: readonly string[]): Invitation {
  const acceptedByMemberId = row[10] === '' ? undefined : (row[10] as string);
  const revokedAt = row[11] === '' ? undefined : (row[11] as string);
  return assertValidInvitation({
    id: row[0],
    recipientLabel: row[1],
    recipientIdentityProvider: row[2],
    recipientIdentitySubject: row[3],
    role: row[4],
    tokenHash: row[5],
    issuedByMemberId: row[6],
    issuedAt: row[7],
    expiresAt: row[8],
    status: row[9],
    ...(acceptedByMemberId === undefined ? {} : { acceptedByMemberId }),
    ...(revokedAt === undefined ? {} : { revokedAt }),
  });
}

export function encodeAssetRow(asset: AssetMetadata): string[] {
  return [
    asset.id,
    asset.questId ?? '',
    asset.ownerMemberId,
    asset.kind,
    asset.mediaType,
    String(asset.byteSize),
    asset.checksumSha256,
    asset.storageProvider,
    asset.storageKey,
    asset.visibility,
    asset.createdAt,
  ];
}

export function decodeAssetRow(row: readonly string[]): AssetMetadata {
  return assertValidAssetMetadata({
    id: row[0],
    questId: row[1] === '' ? null : row[1],
    ownerMemberId: row[2],
    kind: row[3],
    mediaType: row[4],
    byteSize: Number(row[5]),
    checksumSha256: row[6],
    storageProvider: row[7],
    storageKey: row[8],
    visibility: row[9],
    createdAt: row[10],
  });
}

export const DURABLE_REQUEST_STATUSES = ['pending', 'completed'] as const;
export type DurableRequestStatus = (typeof DURABLE_REQUEST_STATUSES)[number];

export interface DurableRequestRecord {
  readonly requestKey: string;
  readonly actorKey: string;
  readonly idempotencyKey: string;
  readonly operation: string;
  readonly fingerprint: string;
  readonly status: DurableRequestStatus;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly result: unknown;
}

export function encodeRequestRow(request: DurableRequestRecord): string[] {
  return [
    request.requestKey,
    request.actorKey,
    request.idempotencyKey,
    request.operation,
    request.fingerprint,
    request.status,
    request.createdAt,
    request.updatedAt,
    JSON.stringify(request.result),
  ];
}

export function decodeRequestRow(row: readonly string[]): DurableRequestRecord {
  const parsed = parseJsonCell(row[8] as string, 'request.result');
  assertRecord(parsed, 'request.result');
  return {
    requestKey: assertText(row[0], 'request.requestKey', 1, 400),
    actorKey: assertText(row[1], 'request.actorKey', 1, 200),
    idempotencyKey: row[2] as string,
    operation: assertText(row[3], 'request.operation', 1, 80),
    fingerprint: assertText(row[4], 'request.fingerprint', 1, 8000),
    status: assertEnum(row[5], DURABLE_REQUEST_STATUSES, 'request.status'),
    createdAt: parseIsoDateTime(row[6], 'request.createdAt'),
    updatedAt: parseIsoDateTime(row[7], 'request.updatedAt'),
    result: parsed,
  };
}

function encodeV2Boolean(value: unknown, field: string): string {
  if (typeof value !== 'boolean') {
    throw new DomainValidationError(`${field} must be a boolean.`, { field });
  }
  return value ? 'true' : 'false';
}

function encodeV2Integer(
  value: unknown,
  field: string,
  minimum: number,
): string {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new DomainValidationError(`${field} must be an integer.`, { field });
  }
  return String(parseV2Integer(String(value), field, minimum));
}

function encodeV2OptionalInteger(
  value: number | undefined,
  field: string,
  minimum: number,
): string {
  return value === undefined ? '' : encodeV2Integer(value, field, minimum);
}

function encodeV2OptionalText(
  value: string | undefined,
  field: string,
  maxLength = MAX_SHEET_TEXT_LENGTH,
): string {
  return value === undefined
    ? ''
    : parseV2RequiredText(value, field, maxLength);
}

function encodeV2OptionalDate(
  value: IsoDate | undefined,
  field: string,
): string {
  return value === undefined ? '' : parseV2Date(value, field);
}

function encodeV2OptionalDateTime(
  value: IsoDateTime | undefined,
  field: string,
): string {
  return value === undefined ? '' : parseV2DateTime(value, field);
}

export function encodeAbilityRowV2(ability: Ability): string[] {
  return [
    parseV2Id(ability.id, 'ability', 'ability.id'),
    parseV2Id(ability.characterId, 'character', 'ability.characterId'),
    parseV2RequiredText(ability.name, 'ability.name'),
    parseV2RequiredText(ability.description, 'ability.description'),
    encodeV2Boolean(ability.isUltimate, 'ability.isUltimate'),
    encodeV2Boolean(ability.isSignature, 'ability.isSignature'),
    encodeV2Integer(ability.sortOrder, 'ability.sortOrder', 0),
    encodeV2Integer(ability.revision, 'ability.revision', 1),
  ];
}

export function decodeAbilityRowV2(row: readonly SheetCellValue[]): Ability {
  const r = normalizeV2Row('Abilities', row);
  return {
    id: parseV2Id(r[0], 'ability', 'ability.id'),
    characterId: parseV2Id<CharacterId>(
      r[1],
      'character',
      'ability.characterId',
    ),
    name: parseV2RequiredText(r[2], 'ability.name'),
    description: parseV2RequiredText(r[3], 'ability.description'),
    isUltimate: parseV2Boolean(r[4], 'ability.isUltimate'),
    isSignature: parseV2Boolean(r[5], 'ability.isSignature'),
    sortOrder: parseV2Integer(r[6], 'ability.sortOrder', 0),
    revision: parseV2Integer(r[7], 'ability.revision', 1),
  };
}

export function encodeQuestMilestoneRowV2(milestone: QuestMilestone): string[] {
  return [
    parseV2Id(milestone.id, 'milestone', 'questMilestone.id'),
    parseV2Id(milestone.questId, 'quest', 'questMilestone.questId'),
    parseV2RequiredText(milestone.title, 'questMilestone.title'),
    encodeV2OptionalText(milestone.description, 'questMilestone.description'),
    encodeV2OptionalDate(milestone.dueDate, 'questMilestone.dueDate'),
    encodeV2Boolean(milestone.isCompleted, 'questMilestone.isCompleted'),
    encodeV2Integer(milestone.sortOrder, 'questMilestone.sortOrder', 0),
    encodeV2OptionalText(
      milestone.sourceBlockId,
      'questMilestone.sourceBlockId',
      200,
    ),
  ];
}

export function decodeQuestMilestoneRowV2(
  row: readonly SheetCellValue[],
): QuestMilestone {
  const r = normalizeV2Row('QuestMilestones', row);
  const description = parseV2OptionalText(r[3], 'questMilestone.description');
  const dueDate = parseV2OptionalDate(r[4], 'questMilestone.dueDate');
  const sourceBlockId = parseV2OptionalText(
    r[7],
    'questMilestone.sourceBlockId',
    200,
  );
  return {
    id: parseV2Id(r[0], 'milestone', 'questMilestone.id'),
    questId: parseV2Id<QuestId>(r[1], 'quest', 'questMilestone.questId'),
    title: parseV2RequiredText(r[2], 'questMilestone.title'),
    ...(description === undefined ? {} : { description }),
    ...(dueDate === undefined ? {} : { dueDate }),
    isCompleted: parseV2Boolean(r[5], 'questMilestone.isCompleted'),
    sortOrder: parseV2Integer(r[6], 'questMilestone.sortOrder', 0),
    ...(sourceBlockId === undefined ? {} : { sourceBlockId }),
  };
}

export function encodeAdventureRowV2(adventure: Adventure): string[] {
  return [
    parseV2Id(adventure.id, 'adventure', 'adventure.id'),
    encodeV2OptionalInteger(adventure.episode, 'adventure.episode', 0),
    parseV2RequiredText(adventure.title, 'adventure.title'),
    adventure.questId === undefined
      ? ''
      : parseV2Id(adventure.questId, 'quest', 'adventure.questId'),
    adventure.locationId === undefined
      ? ''
      : parseV2Id(adventure.locationId, 'location', 'adventure.locationId'),
    encodeV2OptionalDate(adventure.occurredDate, 'adventure.occurredDate'),
    encodeV2OptionalText(adventure.description, 'adventure.description'),
    encodeV2OptionalText(adventure.newCanon, 'adventure.newCanon'),
    encodeV2OptionalInteger(adventure.xp, 'adventure.xp', 0),
    parseV2RequiredText(adventure.status, 'adventure.status'),
    encodeV2Integer(adventure.revision, 'adventure.revision', 1),
    encodeV2OptionalDateTime(adventure.updatedAt, 'adventure.updatedAt'),
    encodeV2OptionalText(
      adventure.sourceBlockId,
      'adventure.sourceBlockId',
      200,
    ),
  ];
}

export function decodeAdventureRowV2(
  row: readonly SheetCellValue[],
): Adventure {
  const r = normalizeV2Row('Adventures', row);
  const episode = parseV2OptionalInteger(r[1], 'adventure.episode', 0);
  const questId = parseV2OptionalId<QuestId>(
    r[3],
    'quest',
    'adventure.questId',
  );
  const locationId = parseV2OptionalId(
    r[4],
    'location',
    'adventure.locationId',
  );
  const occurredDate = parseV2OptionalDate(r[5], 'adventure.occurredDate');
  const description = parseV2OptionalText(r[6], 'adventure.description');
  const newCanon = parseV2OptionalText(r[7], 'adventure.newCanon');
  const xp = parseV2OptionalInteger(r[8], 'adventure.xp', 0);
  const updatedAt = parseV2OptionalDateTime(r[11], 'adventure.updatedAt');
  const sourceBlockId = parseV2OptionalText(
    r[12],
    'adventure.sourceBlockId',
    200,
  );
  return {
    id: parseV2Id(r[0], 'adventure', 'adventure.id'),
    ...(episode === undefined ? {} : { episode }),
    title: parseV2RequiredText(r[2], 'adventure.title'),
    ...(questId === undefined ? {} : { questId }),
    ...(locationId === undefined ? {} : { locationId }),
    ...(occurredDate === undefined ? {} : { occurredDate }),
    ...(description === undefined ? {} : { description }),
    ...(newCanon === undefined ? {} : { newCanon }),
    ...(xp === undefined ? {} : { xp }),
    status: parseV2RequiredText(r[9], 'adventure.status'),
    revision: parseV2Integer(r[10], 'adventure.revision', 1),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(sourceBlockId === undefined ? {} : { sourceBlockId }),
  };
}

export function encodeInventoryRowV2(item: InventoryItem): string[] {
  return [
    parseV2Id(item.id, 'item', 'inventory.id'),
    parseV2RequiredText(item.name, 'inventory.name'),
    encodeV2OptionalText(item.rarity, 'inventory.rarity'),
    encodeV2OptionalText(item.effect, 'inventory.effect'),
    item.characterId === undefined
      ? ''
      : parseV2Id(item.characterId, 'character', 'inventory.characterId'),
    encodeV2Integer(item.revision, 'inventory.revision', 1),
    encodeV2OptionalText(item.sourceBlockId, 'inventory.sourceBlockId', 200),
  ];
}

export function decodeInventoryRowV2(
  row: readonly SheetCellValue[],
): InventoryItem {
  const r = normalizeV2Row('Inventory', row);
  const rarity = parseV2OptionalText(r[2], 'inventory.rarity');
  const effect = parseV2OptionalText(r[3], 'inventory.effect');
  const characterId = parseV2OptionalId<CharacterId>(
    r[4],
    'character',
    'inventory.characterId',
  );
  const sourceBlockId = parseV2OptionalText(
    r[6],
    'inventory.sourceBlockId',
    200,
  );
  return {
    id: parseV2Id(r[0], 'item', 'inventory.id'),
    name: parseV2RequiredText(r[1], 'inventory.name'),
    ...(rarity === undefined ? {} : { rarity }),
    ...(effect === undefined ? {} : { effect }),
    ...(characterId === undefined ? {} : { characterId }),
    revision: parseV2Integer(r[5], 'inventory.revision', 1),
    ...(sourceBlockId === undefined ? {} : { sourceBlockId }),
  };
}

export function encodeLocationRowV2(location: Location): string[] {
  return [
    parseV2Id(location.id, 'location', 'location.id'),
    parseV2RequiredText(location.name, 'location.name'),
    encodeV2OptionalText(location.description, 'location.description'),
    encodeV2OptionalText(location.status, 'location.status'),
    location.questId === undefined
      ? ''
      : parseV2Id(location.questId, 'quest', 'location.questId'),
    encodeV2Integer(location.revision, 'location.revision', 1),
    encodeV2OptionalText(location.sourceBlockId, 'location.sourceBlockId', 200),
  ];
}

export function decodeLocationRowV2(row: readonly SheetCellValue[]): Location {
  const r = normalizeV2Row('Locations', row);
  const description = parseV2OptionalText(r[2], 'location.description');
  const status = parseV2OptionalText(r[3], 'location.status');
  const questId = parseV2OptionalId<QuestId>(r[4], 'quest', 'location.questId');
  const sourceBlockId = parseV2OptionalText(
    r[6],
    'location.sourceBlockId',
    200,
  );
  return {
    id: parseV2Id(r[0], 'location', 'location.id'),
    name: parseV2RequiredText(r[1], 'location.name'),
    ...(description === undefined ? {} : { description }),
    ...(status === undefined ? {} : { status }),
    ...(questId === undefined ? {} : { questId }),
    revision: parseV2Integer(r[5], 'location.revision', 1),
    ...(sourceBlockId === undefined ? {} : { sourceBlockId }),
  };
}

export function encodeVillainRowV2(villain: Villain): string[] {
  return [
    parseV2Id(villain.id, 'villain', 'villain.id'),
    parseV2RequiredText(villain.name, 'villain.name'),
    encodeV2OptionalText(villain.description, 'villain.description'),
    encodeV2Integer(villain.revision, 'villain.revision', 1),
    encodeV2OptionalText(villain.sourceBlockId, 'villain.sourceBlockId', 200),
  ];
}

export function decodeVillainRowV2(row: readonly SheetCellValue[]): Villain {
  const r = normalizeV2Row('Villains', row);
  const description = parseV2OptionalText(r[2], 'villain.description');
  const sourceBlockId = parseV2OptionalText(r[4], 'villain.sourceBlockId', 200);
  return {
    id: parseV2Id(r[0], 'villain', 'villain.id'),
    name: parseV2RequiredText(r[1], 'villain.name'),
    ...(description === undefined ? {} : { description }),
    revision: parseV2Integer(r[3], 'villain.revision', 1),
    ...(sourceBlockId === undefined ? {} : { sourceBlockId }),
  };
}

export function encodePromptRowV2(prompt: Prompt): string[] {
  return [
    parseV2Id(prompt.id, 'prompt', 'prompt.id'),
    parseV2RequiredText(prompt.name, 'prompt.name'),
    assertEnum(prompt.style, PROMPT_STYLES, 'prompt.style'),
    parseV2RequiredText(prompt.prompt, 'prompt.prompt'),
    encodeV2OptionalText(prompt.sourceBlockId, 'prompt.sourceBlockId', 200),
  ];
}

export function decodePromptRowV2(row: readonly SheetCellValue[]): Prompt {
  const r = normalizeV2Row('Prompts', row);
  const sourceBlockId = parseV2OptionalText(r[4], 'prompt.sourceBlockId', 200);
  return {
    id: parseV2Id(r[0], 'prompt', 'prompt.id'),
    name: parseV2RequiredText(r[1], 'prompt.name'),
    style: assertEnum(r[2], PROMPT_STYLES, 'prompt.style'),
    prompt: parseV2RequiredText(r[3], 'prompt.prompt'),
    ...(sourceBlockId === undefined ? {} : { sourceBlockId }),
  };
}

export function encodeCampaignRowV2(campaign: Campaign): string[] {
  return [
    parseV2Id(campaign.id, 'campaign', 'campaign.id'),
    parseV2RequiredText(campaign.title, 'campaign.title'),
    parseV2RequiredText(campaign.content, 'campaign.content'),
    encodeV2Integer(campaign.revision, 'campaign.revision', 1),
    encodeV2OptionalText(campaign.sourceBlockId, 'campaign.sourceBlockId', 200),
  ];
}

export function decodeCampaignRowV2(row: readonly SheetCellValue[]): Campaign {
  const r = normalizeV2Row('Campaign', row);
  const sourceBlockId = parseV2OptionalText(
    r[4],
    'campaign.sourceBlockId',
    200,
  );
  return {
    id: parseV2Id(r[0], 'campaign', 'campaign.id'),
    title: parseV2RequiredText(r[1], 'campaign.title'),
    content: parseV2RequiredText(r[2], 'campaign.content'),
    revision: parseV2Integer(r[3], 'campaign.revision', 1),
    ...(sourceBlockId === undefined ? {} : { sourceBlockId }),
  };
}

export function encodeGuideBlockRowV2(block: GuideBlock): string[] {
  return [
    parseV2RequiredText(block.blockId, 'guideBlock.blockId', 200),
    encodeV2Integer(block.sortOrder, 'guideBlock.sortOrder', 0),
    parseV2RequiredText(block.markdown, 'guideBlock.markdown'),
    parseV2RequiredText(block.sourcePage, 'guideBlock.sourcePage'),
    encodeV2Integer(block.sourceSequence, 'guideBlock.sourceSequence', 0),
  ];
}

export function decodeGuideBlockRowV2(
  row: readonly SheetCellValue[],
): GuideBlock {
  const r = normalizeV2Row('GuideBlocks', row);
  return {
    blockId: parseV2RequiredText(r[0], 'guideBlock.blockId', 200),
    sortOrder: parseV2Integer(r[1], 'guideBlock.sortOrder', 0),
    markdown: parseV2RequiredText(r[2], 'guideBlock.markdown'),
    sourcePage: parseV2RequiredText(r[3], 'guideBlock.sourcePage'),
    sourceSequence: parseV2Integer(r[4], 'guideBlock.sourceSequence', 0),
  };
}

function assertInvitationLifecycle(invitation: Invitation): void {
  if (
    invitation.status === 'accepted' &&
    (invitation.acceptedByMemberId === undefined ||
      invitation.claimedAt === undefined)
  ) {
    throw new DomainValidationError(
      'Accepted invitations require acceptedByMemberId and claimedAt.',
      { field: 'invitation.claimedAt' },
    );
  }
  if (invitation.status === 'revoked' && invitation.revokedAt === undefined) {
    throw new DomainValidationError('Revoked invitations require revokedAt.', {
      field: 'invitation.revokedAt',
    });
  }
}

export function encodeInvitationRowV2(invitation: Invitation): string[] {
  const validated = assertValidInvitation(invitation);
  assertInvitationLifecycle(validated);
  return [
    parseV2Id<InvitationId>(validated.id, 'invitation', 'invitation.id'),
    encodeV2OptionalText(
      validated.recipientLabel,
      'invitation.recipientReference',
      80,
    ),
    parseV2RequiredText(validated.tokenHash, 'invitation.tokenHash', 64),
    validated.role,
    parseV2DateTime(validated.expiresAt, 'invitation.expiresAt'),
    validated.status,
    parseV2Id<MemberId>(
      validated.issuedByMemberId,
      'member',
      'invitation.issuerId',
    ),
    validated.acceptedByMemberId === undefined
      ? ''
      : parseV2Id<MemberId>(
          validated.acceptedByMemberId,
          'member',
          'invitation.claimedBy',
        ),
    parseV2DateTime(validated.issuedAt, 'invitation.createdAt'),
    encodeV2OptionalDateTime(validated.claimedAt, 'invitation.claimedAt'),
    validated.recipientIdentityProvider,
    parseV2RequiredText(
      validated.recipientIdentitySubject,
      'invitation.recipientIdentitySubject',
      160,
    ),
    encodeV2OptionalDateTime(validated.revokedAt, 'invitation.revokedAt'),
  ];
}

export function decodeInvitationRowV2(
  row: readonly SheetCellValue[],
): Invitation {
  const r = normalizeV2Row('Invitations', row);
  const recipientLabel = parseV2OptionalText(
    r[1],
    'invitation.recipientReference',
    80,
  );
  const claimedBy = parseV2OptionalId<MemberId>(
    r[7],
    'member',
    'invitation.claimedBy',
  );
  const claimedAt = parseV2OptionalDateTime(r[9], 'invitation.claimedAt');
  const revokedAt = parseV2OptionalDateTime(r[12], 'invitation.revokedAt');
  const invitation = assertValidInvitation({
    id: parseV2Id<InvitationId>(r[0], 'invitation', 'invitation.id'),
    ...(recipientLabel === undefined ? {} : { recipientLabel }),
    tokenHash: parseV2RequiredText(r[2], 'invitation.tokenHash', 64),
    role: r[3],
    expiresAt: parseV2DateTime(r[4], 'invitation.expiresAt'),
    status: r[5],
    issuedByMemberId: parseV2Id<MemberId>(
      r[6],
      'member',
      'invitation.issuerId',
    ),
    ...(claimedBy === undefined ? {} : { acceptedByMemberId: claimedBy }),
    issuedAt: parseV2DateTime(r[8], 'invitation.createdAt'),
    ...(claimedAt === undefined ? {} : { claimedAt }),
    recipientIdentityProvider: r[10],
    recipientIdentitySubject: parseV2RequiredText(
      r[11],
      'invitation.recipientIdentitySubject',
      160,
    ),
    ...(revokedAt === undefined ? {} : { revokedAt }),
  });
  assertInvitationLifecycle(invitation);
  return invitation;
}

export const ASSET_PURPOSES = [
  'avatar',
  'cover',
  'comic',
  'background',
] as const;
export const ASSET_STYLES = ['rpg', 'cartoon', 'pixel'] as const;
export const ASSET_THEMES = ['light', 'dark', 'any'] as const;
export const ASSET_VISIBILITIES = ['private'] as const;
export const ASSET_KINDS = ['image'] as const;

export interface AssetRecordV2 {
  readonly id: string;
  readonly entityType?: string;
  readonly entityId?: string;
  readonly screen?: string;
  readonly purpose: (typeof ASSET_PURPOSES)[number];
  readonly style: (typeof ASSET_STYLES)[number];
  readonly theme: (typeof ASSET_THEMES)[number];
  readonly driveFileId?: string;
  readonly version: number;
  readonly altText?: string;
  readonly sortOrder: number;
  readonly enabled: boolean;
  readonly fileName?: string;
  readonly folder?: string;
  readonly sourceBlockId?: string;
  readonly sourceReference?: string;
  readonly sha256?: string;
  readonly ownerMemberId?: MemberId;
  readonly kind?: (typeof ASSET_KINDS)[number];
  readonly mediaType?: string;
  readonly byteSize?: number;
  readonly storageProvider?: AssetStorageProvider;
  readonly visibility?: (typeof ASSET_VISIBILITIES)[number];
  readonly createdAt?: IsoDateTime;
}

const SHA256_HEX_PATTERN = /^[a-fA-F0-9]{64}$/;

function assertOptionalSha256(
  value: string | undefined,
  field: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!SHA256_HEX_PATTERN.test(value)) {
    throw new DomainValidationError(
      `${field} must be a 64-character SHA-256 hex digest.`,
      { field },
    );
  }
  return value;
}

export function encodeAssetRowV2(asset: AssetRecordV2): string[] {
  const sha256 = assertOptionalSha256(asset.sha256, 'asset.sha256');
  return [
    parseV2Id(asset.id, 'asset', 'asset.id'),
    encodeV2OptionalText(asset.entityType, 'asset.entityType', 200),
    encodeV2OptionalText(asset.entityId, 'asset.entityId', 200),
    encodeV2OptionalText(asset.screen, 'asset.screen', 200),
    assertEnum(asset.purpose, ASSET_PURPOSES, 'asset.purpose'),
    assertEnum(asset.style, ASSET_STYLES, 'asset.style'),
    assertEnum(asset.theme, ASSET_THEMES, 'asset.theme'),
    encodeV2OptionalText(asset.driveFileId, 'asset.driveFileId', 400),
    encodeV2Integer(asset.version, 'asset.version', 1),
    encodeV2OptionalText(asset.altText, 'asset.altText'),
    encodeV2Integer(asset.sortOrder, 'asset.sortOrder', 0),
    encodeV2Boolean(asset.enabled, 'asset.enabled'),
    encodeV2OptionalText(asset.fileName, 'asset.fileName', 400),
    encodeV2OptionalText(asset.folder, 'asset.folder', 400),
    encodeV2OptionalText(asset.sourceBlockId, 'asset.sourceBlockId', 200),
    encodeV2OptionalText(asset.sourceReference, 'asset.sourceReference', 400),
    sha256 ?? '',
    asset.ownerMemberId === undefined
      ? ''
      : parseV2Id<MemberId>(
          asset.ownerMemberId,
          'member',
          'asset.ownerMemberId',
        ),
    asset.kind === undefined
      ? ''
      : assertEnum(asset.kind, ASSET_KINDS, 'asset.kind'),
    encodeV2OptionalText(asset.mediaType, 'asset.mediaType', 100),
    encodeV2OptionalInteger(asset.byteSize, 'asset.byteSize', 1),
    asset.storageProvider === undefined
      ? ''
      : assertEnum(
          asset.storageProvider,
          ASSET_STORAGE_PROVIDERS,
          'asset.storageProvider',
        ),
    asset.visibility === undefined
      ? ''
      : assertEnum(asset.visibility, ASSET_VISIBILITIES, 'asset.visibility'),
    encodeV2OptionalDateTime(asset.createdAt, 'asset.createdAt'),
  ];
}

export function decodeAssetRowV2(
  row: readonly SheetCellValue[],
): AssetRecordV2 {
  const r = normalizeV2Row('Assets', row);
  const entityType = parseV2OptionalText(r[1], 'asset.entityType', 200);
  const entityId = parseV2OptionalText(r[2], 'asset.entityId', 200);
  const screen = parseV2OptionalText(r[3], 'asset.screen', 200);
  const driveFileId = parseV2OptionalText(r[7], 'asset.driveFileId', 400);
  const altText = parseV2OptionalText(r[9], 'asset.altText');
  const fileName = parseV2OptionalText(r[12], 'asset.fileName', 400);
  const folder = parseV2OptionalText(r[13], 'asset.folder', 400);
  const sourceBlockId = parseV2OptionalText(r[14], 'asset.sourceBlockId', 200);
  const sourceReference = parseV2OptionalText(
    r[15],
    'asset.sourceReference',
    400,
  );
  const sha256 = assertOptionalSha256(
    parseV2OptionalText(r[16], 'asset.sha256', 64),
    'asset.sha256',
  );
  const ownerMemberId = parseV2OptionalId<MemberId>(
    r[17],
    'member',
    'asset.ownerMemberId',
  );
  const kind = parseV2OptionalText(r[18], 'asset.kind', 20);
  const mediaType = parseV2OptionalText(r[19], 'asset.mediaType', 100);
  const byteSize = parseV2OptionalInteger(r[20], 'asset.byteSize', 1);
  const storageProvider = parseV2OptionalText(
    r[21],
    'asset.storageProvider',
    40,
  );
  const visibility = parseV2OptionalText(r[22], 'asset.visibility', 40);
  const createdAt = parseV2OptionalDateTime(r[23], 'asset.createdAt');
  const decoded: Record<string, unknown> = {
    id: parseV2Id(r[0], 'asset', 'asset.id'),
    purpose: assertEnum(r[4], ASSET_PURPOSES, 'asset.purpose'),
    style: assertEnum(r[5], ASSET_STYLES, 'asset.style'),
    theme: assertEnum(r[6], ASSET_THEMES, 'asset.theme'),
    version: parseV2Integer(r[8], 'asset.version', 1),
    sortOrder: parseV2Integer(r[10], 'asset.sortOrder', 0),
    enabled: parseV2Boolean(r[11], 'asset.enabled'),
  };
  const optionalFields: readonly (readonly [string, unknown])[] = [
    ['entityType', entityType],
    ['entityId', entityId],
    ['screen', screen],
    ['driveFileId', driveFileId],
    ['altText', altText],
    ['fileName', fileName],
    ['folder', folder],
    ['sourceBlockId', sourceBlockId],
    ['sourceReference', sourceReference],
    ['sha256', sha256],
    ['ownerMemberId', ownerMemberId],
    [
      'kind',
      kind === undefined
        ? undefined
        : assertEnum(kind, ASSET_KINDS, 'asset.kind'),
    ],
    ['mediaType', mediaType],
    ['byteSize', byteSize],
    [
      'storageProvider',
      storageProvider === undefined
        ? undefined
        : assertEnum(
            storageProvider,
            ASSET_STORAGE_PROVIDERS,
            'asset.storageProvider',
          ),
    ],
    [
      'visibility',
      visibility === undefined
        ? undefined
        : assertEnum(visibility, ASSET_VISIBILITIES, 'asset.visibility'),
    ],
    ['createdAt', createdAt],
  ];
  for (const [key, value] of optionalFields) {
    if (value !== undefined) {
      decoded[key] = value;
    }
  }
  return decoded as unknown as AssetRecordV2;
}

export function encodeRequestRowV2(request: EditorialRequest): string[] {
  const validated = assertValidEditorialRequest(request);
  return [
    parseV2Id(validated.id, 'request', 'request.id'),
    parseV2RequiredText(validated.type, 'request.type', 120),
    JSON.stringify(validated.payload),
    parseV2Id<MemberId>(validated.requesterId, 'member', 'request.requesterId'),
    parseV2DateTime(validated.requestedAt, 'request.requestedAt'),
    encodeV2OptionalText(
      validated.targetEntityId,
      'request.targetEntityId',
      200,
    ),
    encodeV2OptionalInteger(
      validated.targetVersion,
      'request.targetVersion',
      0,
    ),
    validated.status,
    encodeV2OptionalText(validated.attemptId, 'request.attemptId', 200),
    encodeV2Integer(validated.attemptCount, 'request.attemptCount', 0),
    encodeV2OptionalDateTime(validated.claimedAt, 'request.claimedAt'),
    encodeV2OptionalDateTime(validated.leaseUntil, 'request.leaseUntil'),
    validated.resultReferences === null
      ? ''
      : JSON.stringify(validated.resultReferences),
    encodeV2OptionalText(validated.errorSummary, 'request.errorSummary', 2000),
    parseV2DateTime(validated.updatedAt, 'request.updatedAt'),
    encodeV2Integer(validated.revision, 'request.revision', 1),
    String(parseIdempotencyKey(validated.idempotencyKey)),
    encodeV2OptionalText(validated.processorId, 'request.processorId', 200),
  ];
}

export function decodeRequestRowV2(
  row: readonly SheetCellValue[],
): EditorialRequest {
  const r = normalizeV2Row('Requests', row);
  const targetEntityId = parseV2OptionalText(
    r[5],
    'request.targetEntityId',
    200,
  );
  const targetVersion = parseV2OptionalInteger(
    r[6],
    'request.targetVersion',
    0,
  );
  const attemptId = parseV2OptionalText(r[8], 'request.attemptId', 200);
  const claimedAt = parseV2OptionalDateTime(r[10], 'request.claimedAt');
  const leaseUntil = parseV2OptionalDateTime(r[11], 'request.leaseUntil');
  const resultReferences =
    r[12] === '' ? null : parseV2JsonArray(r[12], 'request.resultReferences');
  const errorSummary = parseV2OptionalText(r[13], 'request.errorSummary', 2000);
  const processorId = parseV2OptionalText(r[17], 'request.processorId', 200);
  return assertValidEditorialRequest({
    id: parseV2Id(r[0], 'request', 'request.id'),
    type: parseV2RequiredText(r[1], 'request.type', 120),
    payload: parseV2JsonObject(r[2], 'request.payload'),
    requesterId: parseV2Id<MemberId>(r[3], 'member', 'request.requesterId'),
    requestedAt: parseV2DateTime(r[4], 'request.requestedAt'),
    ...(targetEntityId === undefined ? {} : { targetEntityId }),
    ...(targetVersion === undefined ? {} : { targetVersion }),
    status: r[7],
    ...(attemptId === undefined ? {} : { attemptId }),
    attemptCount: parseV2Integer(r[9], 'request.attemptCount', 0),
    ...(claimedAt === undefined ? {} : { claimedAt }),
    ...(leaseUntil === undefined ? {} : { leaseUntil }),
    resultReferences,
    ...(errorSummary === undefined ? {} : { errorSummary }),
    updatedAt: parseV2DateTime(r[14], 'request.updatedAt'),
    revision: parseV2Integer(r[15], 'request.revision', 1),
    idempotencyKey: parseV2RequiredText(r[16], 'request.idempotencyKey', 128),
    ...(processorId === undefined ? {} : { processorId }),
  });
}

export function encodeMetaRowV2(key: string, value: string): string[] {
  return [
    parseV2RequiredText(key, 'meta.key', 200),
    parseV2RequiredText(value, 'meta.value'),
  ];
}

export function decodeMetaRowV2(row: readonly SheetCellValue[]): {
  readonly key: string;
  readonly value: string;
} {
  const r = normalizeV2Row('Meta', row);
  return {
    key: parseV2RequiredText(r[0], 'meta.key', 200),
    value: parseV2RequiredText(r[1], 'meta.value'),
  };
}

function validateV2MutationJournalResult(value: unknown): unknown {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new DomainValidationError(
      'mutationJournal.result must be an object or null.',
      { field: 'mutationJournal.result' },
    );
  }
  return value;
}

export function encodeMutationJournalRowV2(
  entry: DurableRequestRecord,
): string[] {
  const idempotencyKey = parseIdempotencyKey(entry.idempotencyKey);
  if (!SHA256_HEX_PATTERN.test(entry.fingerprint)) {
    throw new DomainValidationError(
      'mutationJournal.fingerprint must be a 64-character SHA-256 hex digest.',
      { field: 'mutationJournal.fingerprint' },
    );
  }
  const result = validateV2MutationJournalResult(entry.result);
  return [
    parseV2RequiredText(entry.requestKey, 'mutationJournal.requestKey', 400),
    parseV2RequiredText(entry.actorKey, 'mutationJournal.actorKey', 200),
    String(idempotencyKey),
    parseV2RequiredText(entry.operation, 'mutationJournal.operation', 80),
    entry.fingerprint,
    assertEnum(
      entry.status,
      DURABLE_REQUEST_STATUSES,
      'mutationJournal.status',
    ),
    parseV2DateTime(entry.createdAt, 'mutationJournal.createdAt'),
    parseV2DateTime(entry.updatedAt, 'mutationJournal.updatedAt'),
    JSON.stringify(result),
  ];
}

export function decodeMutationJournalRowV2(
  row: readonly SheetCellValue[],
): DurableRequestRecord {
  const r = normalizeV2Row('MutationJournal', row);
  const fingerprint = r[4];
  if (
    typeof fingerprint !== 'string' ||
    !SHA256_HEX_PATTERN.test(fingerprint)
  ) {
    throw new DomainValidationError(
      'mutationJournal.fingerprint must be a 64-character SHA-256 hex digest.',
      { field: 'mutationJournal.fingerprint' },
    );
  }
  const parsedResult = parseV2Json(r[8], 'mutationJournal.result');
  const result = validateV2MutationJournalResult(parsedResult);
  return {
    requestKey: parseV2RequiredText(r[0], 'mutationJournal.requestKey', 400),
    actorKey: parseV2RequiredText(r[1], 'mutationJournal.actorKey', 200),
    idempotencyKey: String(parseIdempotencyKey(r[2])),
    operation: parseV2RequiredText(r[3], 'mutationJournal.operation', 80),
    fingerprint,
    status: assertEnum(
      r[5],
      DURABLE_REQUEST_STATUSES,
      'mutationJournal.status',
    ),
    createdAt: parseV2DateTime(r[6], 'mutationJournal.createdAt'),
    updatedAt: parseV2DateTime(r[7], 'mutationJournal.updatedAt'),
    result,
  };
}
