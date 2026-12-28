import { DomainValidationError } from './errors';
import {
  parseAssetId,
  parseCharacterId,
  parseIdempotencyKey,
  parseInvitationId,
  parseMemberId,
  parseProgressEventId,
  parseQuestId,
  parseRequestId,
  parseRevisionId,
} from './ids';
import {
  ASSET_PURPOSES,
  ASSET_STYLES,
  ASSET_THEMES,
  IDENTITY_PROVIDERS,
  INVITATION_STATUSES,
  MEMBER_ROLES,
  MEMBER_STATUSES,
  PROGRESS_EVENT_TYPES,
  QUEST_STATUSES,
  REQUEST_STATUSES,
  type AssetMetadata,
  type Character,
  type FamilyQuestRequest,
  type IdentityProvider,
  type Invitation,
  type IsoDate,
  type IsoDateTime,
  type Member,
  type ProgressEvent,
  type Quest,
  type RecordedTimestamp,
  type RevisionRecord,
} from './models';

const ISO_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const STABLE_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export function assertEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new DomainValidationError(
      `${field} must be one of: ${allowed.join(', ')}.`,
      { field },
    );
  }
  return value as T;
}

export function assertRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DomainValidationError(`${field} must be an object.`, { field });
  }
  return value as Record<string, unknown>;
}

export function assertText(
  value: unknown,
  field: string,
  minLength: number,
  maxLength: number,
): string {
  if (typeof value !== 'string') {
    throw new DomainValidationError(`${field} must be a string.`, { field });
  }
  if (value.trim().length < minLength || value.length > maxLength) {
    throw new DomainValidationError(
      `${field} must be between ${minLength} and ${maxLength} characters and not blank.`,
      { field },
    );
  }
  return value;
}

export function assertOptionalText(
  value: unknown,
  field: string,
  maxLength: number,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return assertText(value, field, 1, maxLength);
}

export function assertPositiveInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new DomainValidationError(`${field} must be a positive integer.`, {
      field,
    });
  }
  return value;
}

export function assertNonNegativeInteger(
  value: unknown,
  field: string,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new DomainValidationError(
      `${field} must be a non-negative integer.`,
      { field },
    );
  }
  return value;
}

export function assertStableIdText(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 80 ||
    !STABLE_ID_PATTERN.test(value)
  ) {
    throw new DomainValidationError(
      `${field} must be a stable lowercase identifier.`,
      { field },
    );
  }
  return value;
}

export function assertSha256Hex(value: unknown, field: string): string {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new DomainValidationError(
      `${field} must be a lowercase SHA-256 hex digest.`,
      { field },
    );
  }
  return value;
}

export function validateIdentity(value: unknown): {
  readonly provider: IdentityProvider;
  readonly subject: string;
} {
  const identity = assertRecord(value, 'identity');
  return {
    provider: assertEnum(
      identity['provider'],
      IDENTITY_PROVIDERS,
      'identity.provider',
    ),
    subject: assertText(identity['subject'], 'identity.subject', 1, 160),
  };
}

export function parseIsoDateTime(
  value: unknown,
  field = 'timestamp',
): IsoDateTime {
  if (typeof value !== 'string' || !ISO_DATETIME_PATTERN.test(value)) {
    throw new DomainValidationError(
      `${field} must be an ISO-8601 UTC timestamp with milliseconds.`,
      { field },
    );
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) {
    throw new DomainValidationError(`${field} must be a valid calendar time.`, {
      field,
    });
  }
  return value as IsoDateTime;
}

export function parseRecordedTimestamp(
  value: unknown,
  field = 'timestamp',
): RecordedTimestamp {
  if (typeof value === 'string' && ISO_DATE_PATTERN.test(value)) {
    return parseIsoDate(value, field);
  }
  return parseIsoDateTime(value, field);
}

export function isDateOnlyRecordedTimestamp(value: string): boolean {
  return ISO_DATE_PATTERN.test(value);
}

export function formatRecordedTimestamp(value: RecordedTimestamp): string {
  return isDateOnlyRecordedTimestamp(value) ? `${value} (date only)` : value;
}

export function parseIsoDate(value: unknown, field = 'date'): IsoDate {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) {
    throw new DomainValidationError(`${field} must be a YYYY-MM-DD date.`, {
      field,
    });
  }
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(parsed) ||
    new Date(parsed).toISOString().slice(0, 10) !== value
  ) {
    throw new DomainValidationError(`${field} must be a valid calendar date.`, {
      field,
    });
  }
  return value as IsoDate;
}

function optionalDateTime(
  value: unknown,
  field: string,
): IsoDateTime | undefined {
  return value === undefined ? undefined : parseIsoDateTime(value, field);
}

function optionalRecordedTimestamp(
  value: unknown,
  field: string,
): RecordedTimestamp | undefined {
  return value === undefined ? undefined : parseRecordedTimestamp(value, field);
}

function optionalDate(value: unknown, field: string): IsoDate | undefined {
  return value === undefined ? undefined : parseIsoDate(value, field);
}

function optionalPositiveInteger(
  value: unknown,
  field: string,
): number | undefined {
  return value === undefined ? undefined : assertPositiveInteger(value, field);
}

function optionalNonNegativeInteger(
  value: unknown,
  field: string,
): number | undefined {
  return value === undefined
    ? undefined
    : assertNonNegativeInteger(value, field);
}

function optionalText(
  value: unknown,
  field: string,
  maxLength = 50000,
): string | undefined {
  return value === undefined
    ? undefined
    : assertText(value, field, 1, maxLength);
}

function optionalHistoricalText(
  value: unknown,
  field: string,
  maxLength: number,
): string | undefined {
  if (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim().length === 0)
  ) {
    return undefined;
  }
  return assertText(value, field, 1, maxLength);
}

function definedEntries(
  entries: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(entries).filter(([, entry]) => entry !== undefined),
  );
}

export function assertValidMember(value: unknown): Member {
  const member = assertRecord(value, 'member');
  const rawProvider = member['identityProvider'];
  const rawSubject = member['identitySubject'];
  const hasIdentity = rawProvider !== undefined || rawSubject !== undefined;
  const identityProvider = hasIdentity
    ? assertEnum(rawProvider, IDENTITY_PROVIDERS, 'member.identityProvider')
    : undefined;
  const identitySubject = hasIdentity
    ? assertText(rawSubject, 'member.identitySubject', 1, 160)
    : undefined;
  return {
    id: parseMemberId(member['id']),
    displayName: assertText(member['displayName'], 'member.displayName', 1, 80),
    role: assertEnum(member['role'], MEMBER_ROLES, 'member.role'),
    status: assertEnum(member['status'], MEMBER_STATUSES, 'member.status'),
    ...definedEntries({
      createdAt: optionalDateTime(member['createdAt'], 'member.createdAt'),
      updatedAt: optionalDateTime(member['updatedAt'], 'member.updatedAt'),
      identityProviderSubject: optionalText(
        member['identityProviderSubject'],
        'member.identityProviderSubject',
        400,
      ),
      identityProvider,
      identitySubject,
    }),
  };
}

export function assertValidCharacter(value: unknown): Character {
  const character = assertRecord(value, 'character');
  const rawMemberId = character['memberId'];
  const memberId =
    rawMemberId === null || rawMemberId === undefined || rawMemberId === ''
      ? null
      : parseMemberId(rawMemberId);
  return {
    id: parseCharacterId(character['id']),
    memberId,
    name: assertText(character['name'], 'character.name', 1, 80),
    ...definedEntries({
      title: optionalText(character['title'], 'character.title', 80),
      characterClass: optionalText(
        character['characterClass'],
        'character.characterClass',
      ),
      summary: optionalText(character['summary'], 'character.summary'),
      signatureAbility: optionalText(
        character['signatureAbility'],
        'character.signatureAbility',
      ),
      equipment: optionalText(character['equipment'], 'character.equipment'),
      comicWeakness: optionalText(
        character['comicWeakness'],
        'character.comicWeakness',
      ),
      visualContinuity: optionalText(
        character['visualContinuity'],
        'character.visualContinuity',
      ),
      personalQuest: optionalText(
        character['personalQuest'],
        'character.personalQuest',
      ),
      canonStatus: optionalText(
        character['canonStatus'],
        'character.canonStatus',
      ),
      revision: optionalPositiveInteger(
        character['revision'],
        'character.revision',
      ),
      updatedAt: optionalRecordedTimestamp(
        character['updatedAt'],
        'character.updatedAt',
      ),
      sourceBlockId: optionalText(
        character['sourceBlockId'],
        'character.sourceBlockId',
        200,
      ),
    }),
  };
}

export function assertValidQuest(value: unknown): Quest {
  const quest = assertRecord(value, 'quest');
  const status = assertEnum(quest['status'], QUEST_STATUSES, 'quest.status');
  const completedByRaw = quest['completedByMemberId'];
  return {
    id: parseQuestId(quest['id']),
    title: assertText(quest['title'], 'quest.title', 1, 120),
    status,
    revision: assertPositiveInteger(quest['revision'], 'quest.revision'),
    updatedAt: parseRecordedTimestamp(quest['updatedAt'], 'quest.updatedAt'),
    ...definedEntries({
      description: optionalHistoricalText(
        quest['description'],
        'quest.description',
        2000,
      ),
      objective: optionalText(quest['objective'], 'quest.objective', 2000),
      dueDate: optionalDate(quest['dueDate'], 'quest.dueDate'),
      reward: optionalText(quest['reward'], 'quest.reward', 2000),
      completedDate: optionalDate(
        quest['completedDate'],
        'quest.completedDate',
      ),
      completedByMemberId:
        completedByRaw === undefined
          ? undefined
          : parseMemberId(completedByRaw),
      sourceBlockId: optionalText(
        quest['sourceBlockId'],
        'quest.sourceBlockId',
        200,
      ),
      sourceNote: optionalText(quest['sourceNote'], 'quest.sourceNote', 2000),
    }),
  };
}

export function assertValidProgressEvent(value: unknown): ProgressEvent {
  const event = assertRecord(value, 'progressEvent');
  const rawPrevious = event['previousStatus'];
  const rawNew = event['newStatus'];
  return {
    id: parseProgressEventId(event['id']),
    questId: parseQuestId(event['questId']),
    type: assertEnum(event['type'], PROGRESS_EVENT_TYPES, 'progressEvent.type'),
    ...definedEntries({
      revision: optionalPositiveInteger(
        event['revision'],
        'progressEvent.revision',
      ),
      actorMemberId:
        event['actorMemberId'] === undefined
          ? undefined
          : parseMemberId(event['actorMemberId']),
      occurredAt: optionalRecordedTimestamp(
        event['occurredAt'],
        'progressEvent.occurredAt',
      ),
      previousStatus:
        rawPrevious === undefined
          ? undefined
          : assertEnum(
              rawPrevious,
              QUEST_STATUSES,
              'progressEvent.previousStatus',
            ),
      newStatus:
        rawNew === undefined
          ? undefined
          : assertEnum(rawNew, QUEST_STATUSES, 'progressEvent.newStatus'),
      reason: optionalText(event['reason'], 'progressEvent.reason', 1000),
      relatedEventId:
        event['relatedEventId'] === undefined
          ? undefined
          : parseProgressEventId(event['relatedEventId']),
      sourceBlockId: optionalText(
        event['sourceBlockId'],
        'progressEvent.sourceBlockId',
        200,
      ),
      note: optionalText(event['note'], 'progressEvent.note', 2000),
    }),
  };
}

export function assertValidInvitation(value: unknown): Invitation {
  const invitation = assertRecord(value, 'invitation');
  const issuedAt = optionalDateTime(
    invitation['issuedAt'],
    'invitation.issuedAt',
  );
  const expiresAt = parseIsoDateTime(
    invitation['expiresAt'],
    'invitation.expiresAt',
  );
  if (issuedAt !== undefined && Date.parse(expiresAt) <= Date.parse(issuedAt)) {
    throw new DomainValidationError(
      'invitation.expiresAt must be after invitation.issuedAt.',
      { field: 'invitation.expiresAt' },
    );
  }
  const rawProvider = invitation['recipientIdentityProvider'];
  const rawSubject = invitation['recipientIdentitySubject'];
  const hasRecipientIdentity =
    rawProvider !== undefined || rawSubject !== undefined;
  const recipientIdentityProvider = hasRecipientIdentity
    ? assertEnum(
        rawProvider,
        IDENTITY_PROVIDERS,
        'invitation.recipientIdentityProvider',
      )
    : undefined;
  const recipientIdentitySubject = hasRecipientIdentity
    ? assertText(rawSubject, 'invitation.recipientIdentitySubject', 1, 160)
    : undefined;
  return {
    id: parseInvitationId(invitation['id']),
    role: assertEnum(invitation['role'], MEMBER_ROLES, 'invitation.role'),
    tokenHash: assertSha256Hex(invitation['tokenHash'], 'invitation.tokenHash'),
    expiresAt,
    status: assertEnum(
      invitation['status'],
      INVITATION_STATUSES,
      'invitation.status',
    ),
    ...definedEntries({
      recipientLabel: optionalText(
        invitation['recipientLabel'],
        'invitation.recipientLabel',
        80,
      ),
      recipientIdentityProvider,
      recipientIdentitySubject,
      issuedByMemberId:
        invitation['issuedByMemberId'] === undefined
          ? undefined
          : parseMemberId(invitation['issuedByMemberId']),
      issuedAt,
      acceptedByMemberId:
        invitation['acceptedByMemberId'] === undefined
          ? undefined
          : parseMemberId(invitation['acceptedByMemberId']),
      claimedAt: optionalDateTime(
        invitation['claimedAt'],
        'invitation.claimedAt',
      ),
      revokedAt: optionalDateTime(
        invitation['revokedAt'],
        'invitation.revokedAt',
      ),
    }),
  };
}

export function assertValidRevisionRecord(value: unknown): RevisionRecord {
  const revision = assertRecord(value, 'revision');
  const rawSchemaVersion = revision['schemaVersion'];
  const snapshotRaw = revision['snapshot'];
  let snapshot: Record<string, unknown> | null = null;
  if (snapshotRaw !== undefined && snapshotRaw !== null) {
    snapshot = assertRecord(snapshotRaw, 'revision.snapshot');
  }
  return {
    id: parseRevisionId(revision['id']),
    entityType: assertText(
      revision['entityType'],
      'revision.entityType',
      1,
      200,
    ),
    entityId: assertText(revision['entityId'], 'revision.entityId', 1, 200),
    operation: assertText(revision['operation'], 'revision.operation', 1, 200),
    newVersion: assertPositiveInteger(
      revision['newVersion'],
      'revision.newVersion',
    ),
    snapshot,
    ...definedEntries({
      actorId:
        revision['actorId'] === undefined ||
        revision['actorId'] === null ||
        revision['actorId'] === ''
          ? undefined
          : parseMemberId(revision['actorId']),
      occurredAt: optionalDateTime(
        revision['occurredAt'],
        'revision.occurredAt',
      ),
      previousVersion: optionalNonNegativeInteger(
        revision['previousVersion'],
        'revision.previousVersion',
      ),
      reason: optionalText(revision['reason'], 'revision.reason', 1000),
      idempotencyKey:
        revision['idempotencyKey'] === undefined ||
        revision['idempotencyKey'] === null ||
        revision['idempotencyKey'] === ''
          ? undefined
          : assertText(
              revision['idempotencyKey'],
              'revision.idempotencyKey',
              3,
              128,
            ),
      schemaVersion:
        rawSchemaVersion === undefined ||
        rawSchemaVersion === null ||
        rawSchemaVersion === ''
          ? undefined
          : assertPositiveInteger(rawSchemaVersion, 'revision.schemaVersion'),
    }),
  };
}

export function assertValidAssetMetadata(value: unknown): AssetMetadata {
  const asset = assertRecord(value, 'asset');
  const checksumRaw = asset['checksumSha256'];
  return {
    id: parseAssetId(asset['id']),
    purpose: assertEnum(asset['purpose'], ASSET_PURPOSES, 'asset.purpose'),
    style: assertEnum(asset['style'], ASSET_STYLES, 'asset.style'),
    theme: assertEnum(asset['theme'], ASSET_THEMES, 'asset.theme'),
    version: assertPositiveInteger(asset['version'], 'asset.version'),
    sortOrder: assertNonNegativeInteger(asset['sortOrder'], 'asset.sortOrder'),
    enabled:
      typeof asset['enabled'] === 'boolean'
        ? asset['enabled']
        : (() => {
            throw new DomainValidationError(
              'asset.enabled must be a boolean.',
              {
                field: 'asset.enabled',
              },
            );
          })(),
    ...definedEntries({
      entityType: optionalText(asset['entityType'], 'asset.entityType', 200),
      entityId: optionalText(asset['entityId'], 'asset.entityId', 200),
      screen: optionalText(asset['screen'], 'asset.screen', 200),
      driveFileId: optionalText(asset['driveFileId'], 'asset.driveFileId', 400),
      altText: optionalText(asset['altText'], 'asset.altText', 400),
      fileName: optionalText(asset['fileName'], 'asset.fileName', 400),
      folder: optionalText(asset['folder'], 'asset.folder', 400),
      sourceBlockId: optionalText(
        asset['sourceBlockId'],
        'asset.sourceBlockId',
        200,
      ),
      sourceReference: optionalText(
        asset['sourceReference'],
        'asset.sourceReference',
        400,
      ),
      checksumSha256:
        checksumRaw === undefined
          ? undefined
          : assertSha256Hex(checksumRaw, 'asset.sha256'),
    }),
  };
}

function parseResultReferences(
  value: unknown,
): readonly Record<string, unknown>[] | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!Array.isArray(value)) {
    throw new DomainValidationError(
      'request.resultReferences must be an array or null.',
      { field: 'request.resultReferences' },
    );
  }
  return value.map((entry, index) =>
    assertRecord(entry, `request.resultReferences[${index}]`),
  );
}

export function assertValidFamilyQuestRequest(
  value: unknown,
): FamilyQuestRequest {
  const request = assertRecord(value, 'request');
  const payload = assertRecord(request['payload'], 'request.payload');
  const targetEntityId = optionalText(
    request['targetEntityId'],
    'request.targetEntityId',
    200,
  );
  const targetVersion = optionalNonNegativeInteger(
    request['targetVersion'],
    'request.targetVersion',
  );
  const attemptCount = optionalNonNegativeInteger(
    request['attemptCount'],
    'request.attemptCount',
  );
  const revision = optionalPositiveInteger(
    request['revision'],
    'request.revision',
  );
  return {
    id: parseRequestId(request['id']),
    type: assertText(request['type'], 'request.type', 1, 120),
    payload,
    requesterId: parseMemberId(request['requesterId']),
    requestedAt: parseIsoDateTime(
      request['requestedAt'],
      'request.requestedAt',
    ),
    status: assertEnum(request['status'], REQUEST_STATUSES, 'request.status'),
    resultReferences: parseResultReferences(request['resultReferences']),
    idempotencyKey: String(parseIdempotencyKey(request['idempotencyKey'])),
    ...definedEntries({
      targetEntityId,
      targetVersion,
      attemptId: optionalText(request['attemptId'], 'request.attemptId', 200),
      attemptCount,
      claimedAt: optionalDateTime(request['claimedAt'], 'request.claimedAt'),
      leaseUntil: optionalDateTime(request['leaseUntil'], 'request.leaseUntil'),
      errorSummary: optionalText(
        request['errorSummary'],
        'request.errorSummary',
        2000,
      ),
      updatedAt: optionalDateTime(request['updatedAt'], 'request.updatedAt'),
      revision,
      processorId: optionalText(
        request['processorId'],
        'request.processorId',
        200,
      ),
      processedAt: optionalDateTime(
        request['processedAt'],
        'request.processedAt',
      ),
    }),
  };
}
