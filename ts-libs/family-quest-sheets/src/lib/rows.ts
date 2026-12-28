import {
  DomainValidationError,
  assertValidAssetMetadata,
  assertValidCharacter,
  assertValidFamilyQuestRequest,
  assertValidInvitation,
  assertValidMember,
  assertValidProgressEvent,
  assertValidQuest,
  assertValidRevisionRecord,
  type AssetMetadata,
  type Character,
  type FamilyQuestRequest,
  type Invitation,
  type Member,
  type ProgressEvent,
  type Quest,
  type RevisionRecord,
} from '@peterjokumsen/family-quest/domain';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  assertFamilyQuestSheetHeader,
} from './schema';
import type { SheetCellValue } from './transport';

export function decodeTableRows<T>(
  sheet: string,
  rows: readonly (readonly SheetCellValue[])[],
  decode: (row: readonly SheetCellValue[]) => T,
): T[] {
  if (rows.length === 0) {
    throw new DomainValidationError(
      `Family Quest sheet ${sheet} is missing headers.`,
      { field: `${sheet}.headers` },
    );
  }
  assertFamilyQuestSheetHeader(sheet, rows[0]);
  return rows
    .slice(1)
    .filter((row) => row.some((cell) => cell !== ''))
    .map((row) => decode(normalizeRow(sheet, row)));
}

function normalizeRow(
  sheet: string,
  row: readonly SheetCellValue[],
): SheetCellValue[] {
  const width = (FAMILY_QUEST_SHEET_HEADERS[sheet] ?? []).length;
  return [
    ...row.slice(0, width),
    ...new Array<SheetCellValue>(Math.max(0, width - row.length)).fill(''),
  ];
}

function cell(row: readonly SheetCellValue[], index: number): SheetCellValue {
  return (row[index] ?? '') as SheetCellValue;
}

function optionalString(
  row: readonly SheetCellValue[],
  index: number,
): string | undefined {
  const value = cell(row, index);
  return value === ''
    ? undefined
    : typeof value === 'string'
      ? value
      : undefined;
}

function requiredString(
  row: readonly SheetCellValue[],
  index: number,
  field: string,
): string {
  const value = cell(row, index);
  if (typeof value !== 'string' || value === '') {
    throw new DomainValidationError(`${field} must be text.`, { field });
  }
  return value;
}

function optionalInteger(
  row: readonly SheetCellValue[],
  index: number,
): number | undefined {
  const value = cell(row, index);
  if (value === '') {
    return undefined;
  }
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value)) {
    return Number(value);
  }
  return undefined;
}

function requiredInteger(
  row: readonly SheetCellValue[],
  index: number,
  field: string,
): number {
  const value = optionalInteger(row, index);
  if (value === undefined) {
    throw new DomainValidationError(`${field} must be an integer.`, {
      field,
    });
  }
  return value;
}

function requiredBoolean(
  row: readonly SheetCellValue[],
  index: number,
  field: string,
): boolean {
  const value = cell(row, index);
  if (typeof value === 'boolean') {
    return value;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  throw new DomainValidationError(`${field} must be a boolean.`, { field });
}

function optionalJson<T>(
  row: readonly SheetCellValue[],
  index: number,
  field: string,
): T | undefined {
  const value = cell(row, index);
  if (value === '') {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new DomainValidationError(`${field} must contain JSON text.`, {
      field,
    });
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new DomainValidationError(`${field} must contain valid JSON.`, {
      field,
    });
  }
}

export function decodeMemberRow(row: readonly SheetCellValue[]): Member {
  return assertValidMember({
    id: cell(row, 0),
    identityProviderSubject: optionalString(row, 1),
    displayName: cell(row, 2),
    role: cell(row, 3),
    status: cell(row, 4),
    createdAt: optionalString(row, 5),
    updatedAt: optionalString(row, 6),
    identityProvider: optionalString(row, 7),
    identitySubject: optionalString(row, 8),
  });
}

export function encodeMemberRow(member: Member): SheetCellValue[] {
  const validated = assertValidMember(member);
  return [
    validated.id,
    validated.identityProviderSubject ?? '',
    validated.displayName,
    validated.role,
    validated.status,
    validated.createdAt ?? '',
    validated.updatedAt ?? '',
    validated.identityProvider ?? '',
    validated.identitySubject ?? '',
  ];
}

export function decodeCharacterRow(row: readonly SheetCellValue[]): Character {
  return assertValidCharacter({
    id: cell(row, 0),
    name: cell(row, 1),
    title: optionalString(row, 2),
    characterClass: optionalString(row, 3),
    summary: optionalString(row, 4),
    signatureAbility: optionalString(row, 5),
    equipment: optionalString(row, 6),
    comicWeakness: optionalString(row, 7),
    visualContinuity: optionalString(row, 8),
    personalQuest: optionalString(row, 9),
    canonStatus: optionalString(row, 10),
    revision: optionalInteger(row, 11),
    updatedAt: optionalString(row, 12),
    sourceBlockId: optionalString(row, 13),
    memberId: optionalString(row, 14) ?? null,
  });
}

export function decodeQuestRow(row: readonly SheetCellValue[]): Quest {
  return assertValidQuest({
    id: cell(row, 0),
    title: cell(row, 1),
    objective: optionalString(row, 2),
    description: cell(row, 3),
    dueDate: optionalString(row, 4),
    status: cell(row, 5),
    reward: optionalString(row, 6),
    completedDate: optionalString(row, 7),
    completedByMemberId: optionalString(row, 8),
    revision: requiredInteger(row, 9, 'quest.revision'),
    updatedAt: requiredString(row, 10, 'quest.updatedAt'),
    sourceBlockId: optionalString(row, 11),
    sourceNote: optionalString(row, 12),
  });
}

export function decodeProgressRow(
  row: readonly SheetCellValue[],
): ProgressEvent {
  return assertValidProgressEvent({
    id: cell(row, 0),
    questId: cell(row, 1),
    type: cell(row, 2),
    actorMemberId: optionalString(row, 3),
    occurredAt: optionalString(row, 4),
    previousStatus: optionalString(row, 5),
    newStatus: optionalString(row, 6),
    reason: optionalString(row, 7),
    relatedEventId: optionalString(row, 8),
    revision: optionalInteger(row, 9),
    sourceBlockId: optionalString(row, 10),
    note: optionalString(row, 11),
  });
}

export function decodeInvitationRow(
  row: readonly SheetCellValue[],
): Invitation {
  return assertValidInvitation({
    id: cell(row, 0),
    recipientLabel: optionalString(row, 1),
    tokenHash: requiredString(row, 2, 'invitation.tokenHash'),
    role: cell(row, 3),
    expiresAt: requiredString(row, 4, 'invitation.expiresAt'),
    status: cell(row, 5),
    issuedByMemberId: optionalString(row, 6),
    acceptedByMemberId: optionalString(row, 7),
    issuedAt: optionalString(row, 8),
    claimedAt: optionalString(row, 9),
    recipientIdentityProvider: optionalString(row, 10),
    recipientIdentitySubject: optionalString(row, 11),
    revokedAt: optionalString(row, 12),
  });
}

export function encodeInvitationRow(invitation: Invitation): SheetCellValue[] {
  const validated = assertValidInvitation(invitation);
  return [
    validated.id,
    validated.recipientLabel ?? '',
    validated.tokenHash,
    validated.role,
    validated.expiresAt,
    validated.status,
    validated.issuedByMemberId ?? '',
    validated.acceptedByMemberId ?? '',
    validated.issuedAt ?? '',
    validated.claimedAt ?? '',
    validated.recipientIdentityProvider ?? '',
    validated.recipientIdentitySubject ?? '',
    validated.revokedAt ?? '',
  ];
}

export function decodeRevisionRow(
  row: readonly SheetCellValue[],
): RevisionRecord {
  const snapshot = optionalJson<Record<string, unknown> | null>(
    row,
    11,
    'revision.snapshot',
  );
  return assertValidRevisionRecord({
    id: cell(row, 0),
    entityType: cell(row, 1),
    entityId: cell(row, 2),
    actorId: optionalString(row, 3),
    occurredAt: optionalString(row, 4),
    operation: cell(row, 5),
    previousVersion: optionalInteger(row, 6),
    newVersion: requiredInteger(row, 7, 'revision.newVersion'),
    reason: optionalString(row, 8),
    idempotencyKey: optionalString(row, 9),
    schemaVersion: optionalInteger(row, 10),
    snapshot: snapshot ?? null,
  });
}

export function decodeRequestRow(
  row: readonly SheetCellValue[],
): FamilyQuestRequest {
  const payload = optionalJson<Record<string, unknown>>(
    row,
    2,
    'request.payload',
  );
  if (payload === undefined) {
    throw new DomainValidationError(
      'request.payload must contain a JSON object.',
      { field: 'request.payload' },
    );
  }
  const resultReferences = optionalJson<
    readonly Record<string, unknown>[] | null
  >(row, 12, 'request.resultReferences');
  return assertValidFamilyQuestRequest({
    id: cell(row, 0),
    type: cell(row, 1),
    payload,
    requesterId: cell(row, 3),
    requestedAt: cell(row, 4),
    targetEntityId: optionalString(row, 5),
    targetVersion: optionalInteger(row, 6),
    status: cell(row, 7),
    attemptId: optionalString(row, 8),
    attemptCount: optionalInteger(row, 9),
    claimedAt: optionalString(row, 10),
    leaseUntil: optionalString(row, 11),
    resultReferences: resultReferences ?? null,
    errorSummary: optionalString(row, 13),
    updatedAt: optionalString(row, 14),
    revision: optionalInteger(row, 15),
    idempotencyKey: requiredString(row, 16, 'request.idempotencyKey'),
    processorId: optionalString(row, 17),
    processedAt: optionalString(row, 18),
  });
}

export function encodeRequestRow(
  request: FamilyQuestRequest,
): SheetCellValue[] {
  const validated = assertValidFamilyQuestRequest(request);
  return [
    validated.id,
    validated.type,
    JSON.stringify(validated.payload),
    validated.requesterId,
    validated.requestedAt,
    validated.targetEntityId ?? '',
    validated.targetVersion ?? '',
    validated.status,
    validated.attemptId ?? '',
    validated.attemptCount ?? '',
    validated.claimedAt ?? '',
    validated.leaseUntil ?? '',
    validated.resultReferences === null
      ? ''
      : JSON.stringify(validated.resultReferences),
    validated.errorSummary ?? '',
    validated.updatedAt ?? '',
    validated.revision ?? '',
    validated.idempotencyKey,
    validated.processorId ?? '',
    validated.processedAt ?? '',
  ];
}

export function decodeAssetRow(row: readonly SheetCellValue[]): AssetMetadata {
  return assertValidAssetMetadata({
    id: cell(row, 0),
    entityType: optionalString(row, 1),
    entityId: optionalString(row, 2),
    screen: optionalString(row, 3),
    purpose: cell(row, 4),
    style: cell(row, 5),
    theme: cell(row, 6),
    driveFileId: optionalString(row, 7),
    version: requiredInteger(row, 8, 'asset.version'),
    altText: optionalString(row, 9),
    sortOrder: requiredInteger(row, 10, 'asset.sortOrder'),
    enabled: requiredBoolean(row, 11, 'asset.enabled'),
    fileName: optionalString(row, 12),
    folder: optionalString(row, 13),
    sourceBlockId: optionalString(row, 14),
    sourceReference: optionalString(row, 15),
    checksumSha256: optionalString(row, 16),
  });
}

export function decodeMetaRows(
  rows: readonly (readonly SheetCellValue[])[],
): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const row of rows.slice(1)) {
    if (row.every((value) => value === '')) {
      continue;
    }
    const key = cell(row, 0);
    const value = cell(row, 1);
    if (typeof key === 'string' && typeof value === 'string') {
      result[key] = value;
    }
  }
  return result;
}
