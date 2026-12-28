import { DomainValidationError } from './errors';

declare const stableIdBrand: unique symbol;

export type BrandedId<TName extends string> = string & {
  readonly [stableIdBrand]: TName;
};

export type MemberId = BrandedId<'MemberId'>;
export type CharacterId = BrandedId<'CharacterId'>;
export type QuestId = BrandedId<'QuestId'>;
export type ProgressEventId = BrandedId<'ProgressEventId'>;
export type InvitationId = BrandedId<'InvitationId'>;
export type RevisionId = BrandedId<'RevisionId'>;
export type AssetId = BrandedId<'AssetId'>;
export type RequestId = BrandedId<'RequestId'>;
export type IdempotencyKey = BrandedId<'IdempotencyKey'>;

const STABLE_ID_MAX_LENGTH = 80;
export const STABLE_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const IDEMPOTENCY_KEY_MIN_LENGTH = 3;
const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

function parseStableId<T extends string>(field: string, value: unknown): T {
  if (typeof value !== 'string') {
    throw new DomainValidationError(`${field} must be a string.`, { field });
  }
  if (value.length === 0 || value.length > STABLE_ID_MAX_LENGTH) {
    throw new DomainValidationError(
      `${field} must be between 1 and ${STABLE_ID_MAX_LENGTH} characters.`,
      { field },
    );
  }
  if (!STABLE_ID_PATTERN.test(value)) {
    throw new DomainValidationError(
      `${field} must be a stable lowercase identifier.`,
      { field },
    );
  }
  return value as T;
}

function parsePrefixedStableId<T extends string>(
  field: string,
  value: unknown,
  prefix: string,
): T {
  const id = parseStableId<T>(field, value) as string;
  if (!id.startsWith(prefix)) {
    throw new DomainValidationError(`${field} must start with '${prefix}'.`, {
      field,
    });
  }
  return id as T;
}

export const parseMemberId = (value: unknown): MemberId =>
  parsePrefixedStableId('memberId', value, 'member-');
export const parseCharacterId = (value: unknown): CharacterId =>
  parseStableId('characterId', value);
export const parseQuestId = (value: unknown): QuestId =>
  parseStableId('questId', value);
export const parseProgressEventId = (value: unknown): ProgressEventId =>
  parseStableId('progressEventId', value);
export const parseInvitationId = (value: unknown): InvitationId =>
  parsePrefixedStableId('invitationId', value, 'invitation-');
export const parseRevisionId = (value: unknown): RevisionId =>
  parsePrefixedStableId('revisionId', value, 'revision-');
export const parseAssetId = (value: unknown): AssetId =>
  parseStableId('assetId', value);
export const parseRequestId = (value: unknown): RequestId =>
  parsePrefixedStableId('requestId', value, 'request-');

function stableIdSuffix(seed: string): string {
  let first = 0xdeadbeef ^ seed.length;
  let second = 0x41c6ce57 ^ seed.length;
  for (const character of seed) {
    const code = character.codePointAt(0) as number;
    first = Math.imul(first ^ code, 2654435761);
    second = Math.imul(second ^ code, 1597334677);
  }
  first =
    Math.imul(first ^ (first >>> 16), 2246822507) ^
    Math.imul(second ^ (second >>> 13), 3266489909);
  second =
    Math.imul(second ^ (second >>> 16), 2246822507) ^
    Math.imul(first ^ (first >>> 13), 3266489909);
  return (
    (second >>> 0).toString(16).padStart(8, '0') +
    (first >>> 0).toString(16).padStart(8, '0')
  );
}

function buildBoundedStableId(
  prefix: string,
  baseId: string,
  revision: number,
): string {
  const candidate = `${prefix}-${baseId}-${revision}`;
  if (candidate.length <= STABLE_ID_MAX_LENGTH) {
    return candidate;
  }
  const suffix = stableIdSuffix(`${baseId}:${revision}`);
  const available = STABLE_ID_MAX_LENGTH - prefix.length - suffix.length - 2;
  return `${prefix}-${baseId.slice(0, available)}-${suffix}`;
}

export const buildProgressEventId = (
  questId: QuestId,
  revision: number,
): ProgressEventId =>
  parseProgressEventId(
    buildBoundedStableId('progress', parseQuestId(questId), revision),
  );

export const buildRevisionId = (
  questId: QuestId,
  revision: number,
): RevisionId =>
  parseRevisionId(
    buildBoundedStableId('revision', parseQuestId(questId), revision),
  );

export function buildRequestId(
  requesterId: MemberId,
  idempotencyKey: string,
): RequestId {
  const key = parseIdempotencyKey(idempotencyKey);
  const suffix = stableIdSuffix(`${requesterId}:${String(key)}`).slice(0, 16);
  return parseRequestId(`request-${suffix}`);
}

export function buildInvitationId(
  actorMemberId: MemberId,
  idempotencyKey: string,
): InvitationId {
  const key = parseIdempotencyKey(idempotencyKey);
  const suffix = stableIdSuffix(`${actorMemberId}:${String(key)}`).slice(0, 16);
  return parseInvitationId(`invitation-${suffix}`);
}

export function parseIdempotencyKey(value: unknown): IdempotencyKey {
  if (typeof value !== 'string') {
    throw new DomainValidationError('idempotencyKey must be a string.', {
      field: 'idempotencyKey',
    });
  }
  if (
    value.length < IDEMPOTENCY_KEY_MIN_LENGTH ||
    value.length > IDEMPOTENCY_KEY_MAX_LENGTH
  ) {
    throw new DomainValidationError(
      `idempotencyKey must be between ${IDEMPOTENCY_KEY_MIN_LENGTH} and ${IDEMPOTENCY_KEY_MAX_LENGTH} characters.`,
      { field: 'idempotencyKey' },
    );
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new DomainValidationError(
      'idempotencyKey contains unsupported characters.',
      { field: 'idempotencyKey' },
    );
  }
  return value as IdempotencyKey;
}
