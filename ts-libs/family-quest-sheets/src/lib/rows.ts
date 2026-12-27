import {
  DomainValidationError,
  assertEnum,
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
  parseIsoDateTime,
  type AssetMetadata,
  type Character,
  type CharacterId,
  type Invitation,
  type IsoDateTime,
  type Member,
  type MemberId,
  type ProgressEvent,
  type Quest,
  type QuestRevision,
  type VerifiedIdentity,
} from '@peterjokumsen/family-quest/domain';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  type FamilyQuestSheetName,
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

export interface StoredMember {
  readonly member: Member;
  readonly identity: VerifiedIdentity;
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
  return [
    value.member.id,
    `${value.identity.provider}:${value.identity.subject}`,
    value.member.displayName,
    value.member.role,
    value.member.status,
    value.member.createdAt,
    value.member.updatedAt ?? '',
  ];
}

export function decodeMemberRowV2(row: readonly string[]): StoredMember {
  const [provider, ...rest] = row[1].split(':');
  const member = assertValidMember({
    id: row[0],
    displayName: row[2],
    role: row[3],
    status: row[4],
    createdAt: row[5],
    updatedAt: row[6] || undefined,
  });
  const identity = assertVerifiedIdentity({
    provider,
    subject: rest.join(':'),
  });
  return { member, identity };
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
  return [
    character.id,
    character.name,
    character.title,
    character.characterClass ?? '',
    character.summary ?? '',
    character.signatureAbility ?? '',
    character.equipment ?? '',
    character.comicWeakness ?? '',
    character.visualContinuity ?? '',
    character.personalQuest ?? '',
    character.canonStatus ?? '',
    String(character.revision ?? ''),
    character.updatedAt ?? '',
    character.sourceBlockId ?? '',
  ];
}

export function decodeCharacterRowV2(row: readonly string[]): Character {
  return {
    id: row[0] as CharacterId,
    memberId: null,
    name: row[1],
    title: row[2],
    characterClass: row[3] || undefined,
    summary: row[4] || undefined,
    signatureAbility: row[5] || undefined,
    equipment: row[6] || undefined,
    comicWeakness: row[7] || undefined,
    visualContinuity: row[8] || undefined,
    personalQuest: row[9] || undefined,
    canonStatus: row[10] || undefined,
    revision: row[11] ? Number(row[11]) : undefined,
    updatedAt: (row[12] || undefined) as IsoDateTime | undefined,
    sourceBlockId: row[13] || undefined,
  };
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
