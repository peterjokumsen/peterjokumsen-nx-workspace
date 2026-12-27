import {
  DomainValidationError,
  IDENTITY_PROVIDERS,
  PROGRESS_EVENT_TYPES,
  QUEST_STATUSES,
  assertEnum,
  assertPositiveInteger,
  assertRecord,
  assertText,
  assertValidAssetMetadata,
  assertValidCharacter,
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
  type AssetMetadata,
  type Character,
  type CharacterId,
  type Invitation,
  type IsoDate,
  type IsoDateTime,
  type Location,
  type Member,
  type MemberId,
  type ProgressEvent,
  type ProgressEventId,
  type ProgressEventType,
  type Quest,
  type QuestId,
  type QuestRevision,
  type QuestStatus,
  type RevisionId,
  type VerifiedIdentity,
} from '@peterjokumsen/family-quest/domain';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_HEADERS,
  type FamilyQuestSheetName,
  type FamilyQuestV2SheetName,
} from './schema';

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
  row: readonly string[],
): string[] {
  const width = FAMILY_QUEST_V2_SHEET_HEADERS[sheet].length;
  if (row.length > width) {
    throw new DomainValidationError(
      `Family Quest v2 sheet ${sheet} row has too many columns.`,
      { field: `${sheet}.row` },
    );
  }
  for (const cell of row) {
    if (typeof cell !== 'string') {
      throw new DomainValidationError(
        `Family Quest v2 sheet ${sheet} cells must be strings.`,
        { field: `${sheet}.row` },
      );
    }
  }
  return [...row, ...new Array<string>(width - row.length).fill('')];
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
  value: string,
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
  value: string,
  field: string,
  maxLength = MAX_SHEET_TEXT_LENGTH,
): string | undefined {
  return value === '' ? undefined : assertText(value, field, 1, maxLength);
}

export function parseV2Boolean(value: string, field: string): boolean {
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  throw new DomainValidationError(`${field} must be 'true' or 'false'.`, {
    field,
  });
}

export function parseV2Integer(
  value: string,
  field: string,
  minimum: number,
): number {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) {
    throw new DomainValidationError(
      `${field} must be a canonical non-negative integer.`,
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
  value: string,
  field: string,
  minimum: number,
): number | undefined {
  return value === '' ? undefined : parseV2Integer(value, field, minimum);
}

export function parseV2Date(value: string, field: string): IsoDate {
  return parseIsoDate(value, field);
}

export function parseV2OptionalDate(
  value: string,
  field: string,
): IsoDate | undefined {
  return value === '' ? undefined : parseIsoDate(value, field);
}

export function parseV2DateTime(value: string, field: string): IsoDateTime {
  return parseIsoDateTime(value, field);
}

export function parseV2OptionalDateTime(
  value: string,
  field: string,
): IsoDateTime | undefined {
  return value === '' ? undefined : parseIsoDateTime(value, field);
}

export function parseV2Json(value: string, field: string): unknown {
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
  value: string,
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
  value: string,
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

export function parseV2JsonArray(value: string, field: string): unknown[] {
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

export function decodeMemberRowV2(row: readonly string[]): StoredMember {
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

export function decodeCharacterRowV2(row: readonly string[]): Character {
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

export function decodeQuestRowV2(row: readonly string[]): Quest {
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

export function decodeRevisionRowV2(row: readonly string[]): RevisionRecordV2 {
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

export function decodeQuestRevisionRowV2(
  row: readonly string[],
): QuestRevision {
  const record = decodeRevisionRowV2(row);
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
  row: readonly string[],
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
    invitation.recipientLabel,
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

export function encodeAbilityRowV2(ability: Ability): string[] {
  return [
    ability.id,
    ability.characterId,
    ability.name,
    ability.description ?? '',
    String(ability.isUltimate ?? false),
    String(ability.isSignature ?? false),
    String(ability.sortOrder ?? ''),
    String(ability.revision ?? ''),
  ];
}

export function decodeAbilityRowV2(row: readonly string[]): Ability {
  return {
    id: row[0],
    characterId: row[1] as CharacterId,
    name: row[2],
    description: row[3] || undefined,
    isUltimate: row[4] === 'true',
    isSignature: row[5] === 'true',
    sortOrder: row[6] ? Number(row[6]) : undefined,
    revision: row[7] ? Number(row[7]) : undefined,
  };
}

export function encodeLocationRowV2(location: Location): string[] {
  return [
    location.id,
    location.name,
    location.description ?? '',
    location.status ?? '',
    location.questId ?? '',
    String(location.revision ?? ''),
    location.sourceBlockId ?? '',
  ];
}

export function decodeLocationRowV2(row: readonly string[]): Location {
  return {
    id: row[0],
    name: row[1],
    description: row[2] || undefined,
    status: row[3] || undefined,
    questId: (row[4] || undefined) as QuestId | undefined,
    revision: row[5] ? Number(row[5]) : undefined,
    sourceBlockId: row[6] || undefined,
  };
}
