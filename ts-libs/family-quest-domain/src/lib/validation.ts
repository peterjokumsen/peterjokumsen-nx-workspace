import { DomainValidationError } from './errors';
import {
  parseAssetId,
  parseCharacterId,
  parseIdempotencyKey,
  parseInvitationId,
  parseMemberId,
  parseProgressEventId,
  parseQuestId,
  parseRevisionId,
} from './ids';
import {
  ASSET_STORAGE_PROVIDERS,
  DISPUTE_RESOLUTION_OUTCOMES,
  EDITORIAL_REQUEST_STATUSES,
  IDENTITY_PROVIDERS,
  INVITATION_STATUSES,
  MEMBER_ROLES,
  MEMBER_STATUSES,
  PROGRESS_EVENT_TYPES,
  QUEST_ACTION_TYPES,
  QUEST_REVISION_ACTIONS,
  QUEST_STATUSES,
  type AssetMetadata,
  type Character,
  type EditorialRequest,
  type FamilyQuestSchemaVersion,
  type IdentityProvider,
  type Invitation,
  type IsoDate,
  type IsoDateTime,
  type Member,
  type ProgressEvent,
  type Quest,
  type QuestAction,
  type QuestCompletion,
  type QuestDispute,
  type QuestDisputeResolution,
  type QuestRevision,
  type QuestStatus,
  type QuestTransitionRequest,
} from './models';

const ISO_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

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
  if (typeof value !== 'object' || value === null) {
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

const STABLE_STRING_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function assertStableIdText(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 80 ||
    !STABLE_STRING_ID_PATTERN.test(value)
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

function assertValidCompletion(value: unknown, field: string): QuestCompletion {
  const completion = assertRecord(value, field);
  const completedByMemberId = parseMemberId(completion['completedByMemberId']);
  const completedAt = parseIsoDateTime(
    completion['completedAt'],
    `${field}.completedAt`,
  );
  const note = assertOptionalText(completion['note'], `${field}.note`, 2000);

  return note === undefined
    ? { completedByMemberId, completedAt }
    : { completedByMemberId, completedAt, note };
}

function assertValidDispute(value: unknown, field: string): QuestDispute {
  const dispute = assertRecord(value, field);
  return {
    disputedByMemberId: parseMemberId(dispute['disputedByMemberId']),
    disputedAt: parseIsoDateTime(dispute['disputedAt'], `${field}.disputedAt`),
    reason: assertText(dispute['reason'], `${field}.reason`, 1, 1000),
    originalCompletion: assertValidCompletion(
      dispute['originalCompletion'],
      `${field}.originalCompletion`,
    ),
  };
}

function assertValidDisputeResolution(
  value: unknown,
  field: string,
): QuestDisputeResolution {
  const resolution = assertRecord(value, field);
  return {
    resolvedByMemberId: parseMemberId(resolution['resolvedByMemberId']),
    resolvedAt: parseIsoDateTime(
      resolution['resolvedAt'],
      `${field}.resolvedAt`,
    ),
    reason: assertText(resolution['reason'], `${field}.reason`, 1, 1000),
    outcome: assertEnum(
      resolution['outcome'],
      DISPUTE_RESOLUTION_OUTCOMES,
      `${field}.outcome`,
    ),
  };
}

export function assertValidMember(value: unknown): Member {
  const member = assertRecord(value, 'member');
  const base = {
    id: parseMemberId(member['id']),
    displayName: assertText(member['displayName'], 'member.displayName', 1, 80),
    role: assertEnum(member['role'], MEMBER_ROLES, 'member.role'),
    status: assertEnum(member['status'], MEMBER_STATUSES, 'member.status'),
    createdAt: parseIsoDateTime(member['createdAt'], 'member.createdAt'),
  };
  const rawUpdatedAt = member['updatedAt'];
  const updatedAt =
    rawUpdatedAt === undefined
      ? undefined
      : parseIsoDateTime(rawUpdatedAt, 'member.updatedAt');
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
    ...base,
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(identityProvider === undefined ? {} : { identityProvider }),
    ...(identitySubject === undefined ? {} : { identitySubject }),
  };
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

export function assertValidCharacter(value: unknown): Character {
  const character = assertRecord(value, 'character');
  const memberId =
    character['memberId'] === null ||
    character['memberId'] === undefined ||
    character['memberId'] === ''
      ? null
      : parseMemberId(character['memberId']);
  const revisionRaw = character['revision'];
  const revision =
    revisionRaw === undefined
      ? undefined
      : assertPositiveInteger(revisionRaw, 'character.revision');
  const updatedAtRaw = character['updatedAt'];
  const updatedAt =
    updatedAtRaw === undefined
      ? undefined
      : parseIsoDateTime(updatedAtRaw, 'character.updatedAt');
  const optional = {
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
    sourceBlockId: optionalText(
      character['sourceBlockId'],
      'character.sourceBlockId',
      200,
    ),
  };
  const definedOptional = Object.fromEntries(
    Object.entries(optional).filter(([, entry]) => entry !== undefined),
  );
  return {
    id: parseCharacterId(character['id']),
    memberId,
    name: assertText(character['name'], 'character.name', 1, 80),
    title: assertText(character['title'], 'character.title', 1, 80),
    ...definedOptional,
    ...(revision === undefined ? {} : { revision }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
}

export function assertValidQuest(value: unknown): Quest {
  const quest = assertRecord(value, 'quest');
  const id = parseQuestId(quest['id']);
  const status = assertEnum(quest['status'], QUEST_STATUSES, 'quest.status');
  const revision = assertPositiveInteger(quest['revision'], 'quest.revision');

  const rawCompletion = quest['completion'];
  const completion =
    rawCompletion === null
      ? null
      : assertValidCompletion(rawCompletion, 'quest.completion');

  if (!Array.isArray(quest['completionHistory'])) {
    throw new DomainValidationError(
      'quest.completionHistory must be an array.',
      { field: 'quest.completionHistory' },
    );
  }
  const completionHistory = quest['completionHistory'].map(
    (entry: unknown, index: number) =>
      assertValidCompletion(entry, `quest.completionHistory[${index}]`),
  );

  const rawDispute = quest['dispute'];
  const dispute =
    rawDispute === null
      ? null
      : assertValidDispute(rawDispute, 'quest.dispute');

  const rawResolution = quest['disputeResolution'];
  const disputeResolution =
    rawResolution === null
      ? null
      : assertValidDisputeResolution(rawResolution, 'quest.disputeResolution');

  assertQuestStateInvariants(status, completion, dispute, disputeResolution);

  const dueDateRaw = quest['dueDate'];
  const dueDate =
    dueDateRaw === undefined
      ? undefined
      : parseIsoDate(dueDateRaw, 'quest.dueDate');
  const completedDateRaw = quest['completedDate'];
  const completedDate =
    completedDateRaw === undefined
      ? undefined
      : parseIsoDate(completedDateRaw, 'quest.completedDate');
  const completedByRaw = quest['completedByMemberId'];
  const completedByMemberId =
    completedByRaw === undefined ? undefined : parseMemberId(completedByRaw);
  const optional = {
    objective: optionalText(quest['objective'], 'quest.objective', 2000),
    reward: optionalText(quest['reward'], 'quest.reward', 2000),
    sourceBlockId: optionalText(
      quest['sourceBlockId'],
      'quest.sourceBlockId',
      200,
    ),
    sourceNote: optionalText(quest['sourceNote'], 'quest.sourceNote', 2000),
  };
  const definedOptional = Object.fromEntries(
    Object.entries(optional).filter(([, entry]) => entry !== undefined),
  );

  return {
    id,
    title: assertText(quest['title'], 'quest.title', 1, 120),
    description: assertText(quest['description'], 'quest.description', 1, 2000),
    status,
    revision,
    createdAt: parseIsoDateTime(quest['createdAt'], 'quest.createdAt'),
    updatedAt: parseIsoDateTime(quest['updatedAt'], 'quest.updatedAt'),
    createdByMemberId: parseMemberId(quest['createdByMemberId']),
    completion,
    completionHistory,
    dispute,
    disputeResolution,
    ...definedOptional,
    ...(dueDate === undefined ? {} : { dueDate }),
    ...(completedDate === undefined ? {} : { completedDate }),
    ...(completedByMemberId === undefined ? {} : { completedByMemberId }),
  };
}

function assertOpenOrInProgressInvariants(
  status: 'open' | 'in-progress',
  completion: QuestCompletion | null,
  dispute: QuestDispute | null,
  disputeResolution: QuestDisputeResolution | null,
): void {
  if (completion !== null) {
    throw new DomainValidationError(
      `A quest in '${status}' status cannot have an active completion.`,
      { field: 'quest.completion' },
    );
  }
  if (dispute === null) {
    if (disputeResolution !== null) {
      throw new DomainValidationError(
        'quest.disputeResolution requires quest.dispute.',
        { field: 'quest.disputeResolution' },
      );
    }
    return;
  }
  if (disputeResolution?.outcome !== 'reopened') {
    throw new DomainValidationError(
      `A quest in '${status}' status with a dispute requires a reopened resolution.`,
      { field: 'quest.disputeResolution' },
    );
  }
}

function assertCompletedInvariants(
  completion: QuestCompletion | null,
  dispute: QuestDispute | null,
  disputeResolution: QuestDisputeResolution | null,
): void {
  if (completion === null) {
    throw new DomainValidationError(
      "A quest in 'completed' status requires completion.",
      { field: 'quest.completion' },
    );
  }
  if (dispute === null) {
    if (disputeResolution !== null) {
      throw new DomainValidationError(
        'quest.disputeResolution requires quest.dispute.',
        { field: 'quest.disputeResolution' },
      );
    }
    return;
  }
  if (disputeResolution?.outcome !== 'upheld-completion') {
    throw new DomainValidationError(
      "A completed quest with a dispute requires an 'upheld-completion' resolution.",
      { field: 'quest.disputeResolution' },
    );
  }
}

function assertDisputedInvariants(
  completion: QuestCompletion | null,
  dispute: QuestDispute | null,
  disputeResolution: QuestDisputeResolution | null,
): void {
  if (completion === null) {
    throw new DomainValidationError(
      "A quest in 'disputed' status requires the disputed completion.",
      { field: 'quest.completion' },
    );
  }
  if (dispute === null) {
    throw new DomainValidationError(
      "A quest in 'disputed' status requires a dispute.",
      { field: 'quest.dispute' },
    );
  }
  if (disputeResolution !== null) {
    throw new DomainValidationError(
      "A quest in 'disputed' status cannot have a resolution.",
      { field: 'quest.disputeResolution' },
    );
  }
}

function assertQuestStateInvariants(
  status: QuestStatus,
  completion: QuestCompletion | null,
  dispute: QuestDispute | null,
  disputeResolution: QuestDisputeResolution | null,
): void {
  switch (status) {
    case 'open':
    case 'in-progress':
      assertOpenOrInProgressInvariants(
        status,
        completion,
        dispute,
        disputeResolution,
      );
      return;
    case 'completed':
      assertCompletedInvariants(completion, dispute, disputeResolution);
      return;
    case 'disputed':
      assertDisputedInvariants(completion, dispute, disputeResolution);
  }
}

export function assertValidProgressEvent(value: unknown): ProgressEvent {
  const event = assertRecord(value, 'progressEvent');
  const note = assertOptionalText(event['note'], 'progressEvent.note', 2000);
  const rawPreviousStatus = event['previousStatus'];
  const previousStatus =
    rawPreviousStatus === undefined
      ? undefined
      : assertEnum(
          rawPreviousStatus,
          QUEST_STATUSES,
          'progressEvent.previousStatus',
        );
  const rawNewStatus = event['newStatus'];
  const newStatus =
    rawNewStatus === undefined
      ? undefined
      : assertEnum(rawNewStatus, QUEST_STATUSES, 'progressEvent.newStatus');
  const reason = assertOptionalText(
    event['reason'],
    'progressEvent.reason',
    1000,
  );
  const rawRelated = event['relatedEventId'];
  const relatedEventId =
    rawRelated === undefined ? undefined : parseProgressEventId(rawRelated);
  const sourceBlockId = optionalText(
    event['sourceBlockId'],
    'progressEvent.sourceBlockId',
    200,
  );
  const base = {
    id: parseProgressEventId(event['id']),
    questId: parseQuestId(event['questId']),
    revision: assertPositiveInteger(
      event['revision'],
      'progressEvent.revision',
    ),
    type: assertEnum(event['type'], PROGRESS_EVENT_TYPES, 'progressEvent.type'),
    actorMemberId: parseMemberId(event['actorMemberId']),
    occurredAt: parseIsoDateTime(
      event['occurredAt'],
      'progressEvent.occurredAt',
    ),
  };
  return {
    ...base,
    ...(note === undefined ? {} : { note }),
    ...(previousStatus === undefined ? {} : { previousStatus }),
    ...(newStatus === undefined ? {} : { newStatus }),
    ...(reason === undefined ? {} : { reason }),
    ...(relatedEventId === undefined ? {} : { relatedEventId }),
    ...(sourceBlockId === undefined ? {} : { sourceBlockId }),
  };
}

export function assertValidInvitation(value: unknown): Invitation {
  const invitation = assertRecord(value, 'invitation');
  const issuedAt = parseIsoDateTime(
    invitation['issuedAt'],
    'invitation.issuedAt',
  );
  const expiresAt = parseIsoDateTime(
    invitation['expiresAt'],
    'invitation.expiresAt',
  );
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) {
    throw new DomainValidationError(
      'invitation.expiresAt must be after invitation.issuedAt.',
      { field: 'invitation.expiresAt' },
    );
  }

  const recipientLabel = assertOptionalText(
    invitation['recipientLabel'],
    'invitation.recipientLabel',
    80,
  );
  const rawAcceptedBy = invitation['acceptedByMemberId'];
  const acceptedByMemberId =
    rawAcceptedBy === undefined ? undefined : parseMemberId(rawAcceptedBy);
  const rawClaimedAt = invitation['claimedAt'];
  const claimedAt =
    rawClaimedAt === undefined
      ? undefined
      : parseIsoDateTime(rawClaimedAt, 'invitation.claimedAt');
  const rawRevokedAt = invitation['revokedAt'];
  const revokedAt =
    rawRevokedAt === undefined
      ? undefined
      : parseIsoDateTime(rawRevokedAt, 'invitation.revokedAt');

  return {
    id: parseInvitationId(invitation['id']),
    recipientIdentityProvider: assertEnum(
      invitation['recipientIdentityProvider'],
      IDENTITY_PROVIDERS,
      'invitation.recipientIdentityProvider',
    ),
    recipientIdentitySubject: assertText(
      invitation['recipientIdentitySubject'],
      'invitation.recipientIdentitySubject',
      1,
      160,
    ),
    role: assertEnum(invitation['role'], MEMBER_ROLES, 'invitation.role'),
    tokenHash: assertSha256Hex(invitation['tokenHash'], 'invitation.tokenHash'),
    issuedByMemberId: parseMemberId(invitation['issuedByMemberId']),
    issuedAt,
    expiresAt,
    status: assertEnum(
      invitation['status'],
      INVITATION_STATUSES,
      'invitation.status',
    ),
    ...(recipientLabel === undefined ? {} : { recipientLabel }),
    ...(acceptedByMemberId === undefined ? {} : { acceptedByMemberId }),
    ...(claimedAt === undefined ? {} : { claimedAt }),
    ...(revokedAt === undefined ? {} : { revokedAt }),
  };
}

function assertValidResultReference(
  value: unknown,
  field: string,
): Record<string, unknown> {
  const reference = assertRecord(value, field);
  if (Array.isArray(value)) {
    throw new DomainValidationError(`${field} must be an object.`, { field });
  }
  return reference;
}

export function assertValidEditorialRequest(value: unknown): EditorialRequest {
  const request = assertRecord(value, 'request');
  const payload = assertRecord(request['payload'], 'request.payload');
  if (Array.isArray(request['payload'])) {
    throw new DomainValidationError('request.payload must be an object.', {
      field: 'request.payload',
    });
  }
  const rawReferences = request['resultReferences'];
  let resultReferences: readonly Record<string, unknown>[] | null;
  if (rawReferences === null) {
    resultReferences = null;
  } else if (Array.isArray(rawReferences)) {
    resultReferences = rawReferences.map((entry, index) =>
      assertValidResultReference(entry, `request.resultReferences[${index}]`),
    );
  } else {
    throw new DomainValidationError(
      'request.resultReferences must be an array or null.',
      { field: 'request.resultReferences' },
    );
  }
  const items = assertRecord(request, 'request');
  const requesterId = parseMemberId(items['requesterId']);
  const targetEntityId = optionalText(
    items['targetEntityId'],
    'request.targetEntityId',
    200,
  );
  const rawTargetVersion = items['targetVersion'];
  const targetVersion =
    rawTargetVersion === undefined
      ? undefined
      : assertNonNegativeInteger(rawTargetVersion, 'request.targetVersion');
  const attemptId = optionalText(items['attemptId'], 'request.attemptId', 200);
  const claimedAt =
    items['claimedAt'] === undefined
      ? undefined
      : parseIsoDateTime(items['claimedAt'], 'request.claimedAt');
  const leaseUntil =
    items['leaseUntil'] === undefined
      ? undefined
      : parseIsoDateTime(items['leaseUntil'], 'request.leaseUntil');
  const errorSummary = optionalText(
    items['errorSummary'],
    'request.errorSummary',
    2000,
  );
  const processorId = optionalText(
    items['processorId'],
    'request.processorId',
    200,
  );
  if (processorId !== undefined && processorId === requesterId) {
    throw new DomainValidationError(
      'request.processorId must be distinct from request.requesterId.',
      { field: 'request.processorId' },
    );
  }
  return {
    id: assertStableIdText(items['id'], 'request.id'),
    type: assertText(items['type'], 'request.type', 1, 120),
    payload,
    requesterId,
    requestedAt: parseIsoDateTime(items['requestedAt'], 'request.requestedAt'),
    ...(targetEntityId === undefined ? {} : { targetEntityId }),
    ...(targetVersion === undefined ? {} : { targetVersion }),
    status: assertEnum(
      items['status'],
      EDITORIAL_REQUEST_STATUSES,
      'request.status',
    ),
    ...(attemptId === undefined ? {} : { attemptId }),
    attemptCount: assertNonNegativeInteger(
      items['attemptCount'],
      'request.attemptCount',
    ),
    ...(claimedAt === undefined ? {} : { claimedAt }),
    ...(leaseUntil === undefined ? {} : { leaseUntil }),
    resultReferences,
    ...(errorSummary === undefined ? {} : { errorSummary }),
    updatedAt: parseIsoDateTime(items['updatedAt'], 'request.updatedAt'),
    revision: assertPositiveInteger(items['revision'], 'request.revision'),
    idempotencyKey: String(parseIdempotencyKey(items['idempotencyKey'])),
    ...(processorId === undefined ? {} : { processorId }),
  };
}

export function assertValidAssetMetadata(value: unknown): AssetMetadata {
  const asset = assertRecord(value, 'asset');
  if (asset['kind'] !== 'image') {
    throw new DomainValidationError("asset.kind must be 'image'.", {
      field: 'asset.kind',
    });
  }
  if (asset['visibility'] !== 'private') {
    throw new DomainValidationError("asset.visibility must be 'private'.", {
      field: 'asset.visibility',
    });
  }
  const rawQuestId = asset['questId'];
  const questId = rawQuestId === null ? null : parseQuestId(rawQuestId);

  return {
    id: parseAssetId(asset['id']),
    questId,
    ownerMemberId: parseMemberId(asset['ownerMemberId']),
    kind: 'image',
    mediaType: assertText(asset['mediaType'], 'asset.mediaType', 1, 100),
    byteSize: assertPositiveInteger(asset['byteSize'], 'asset.byteSize'),
    checksumSha256: assertSha256Hex(
      asset['checksumSha256'],
      'asset.checksumSha256',
    ),
    storageProvider: assertEnum(
      asset['storageProvider'],
      ASSET_STORAGE_PROVIDERS,
      'asset.storageProvider',
    ),
    storageKey: assertText(asset['storageKey'], 'asset.storageKey', 1, 200),
    visibility: 'private',
    createdAt: parseIsoDateTime(asset['createdAt'], 'asset.createdAt'),
  };
}

export function assertValidQuestRevision(value: unknown): QuestRevision {
  const revisionRecord = assertRecord(value, 'revision');
  const rawSchemaVersion = revisionRecord['schemaVersion'];
  if (rawSchemaVersion !== 1 && rawSchemaVersion !== 2) {
    throw new DomainValidationError('revision.schemaVersion must be 1 or 2.', {
      field: 'revision.schemaVersion',
    });
  }
  const schemaVersion: FamilyQuestSchemaVersion = rawSchemaVersion;
  const questId = parseQuestId(revisionRecord['questId']);
  const revision = assertPositiveInteger(
    revisionRecord['revision'],
    'revision.revision',
  );
  const snapshot = assertValidQuest(revisionRecord['snapshot']);
  if (snapshot.id !== questId) {
    throw new DomainValidationError(
      'revision.snapshot.id must match revision.questId.',
      { field: 'revision.snapshot.id' },
    );
  }
  if (snapshot.revision !== revision) {
    throw new DomainValidationError(
      'revision.snapshot.revision must match revision.revision.',
      { field: 'revision.snapshot.revision' },
    );
  }
  const reason = assertOptionalText(
    revisionRecord['reason'],
    'revision.reason',
    1000,
  );
  const rawPreviousSnapshot = revisionRecord['previousSnapshot'];
  let previousSnapshot: Quest | null | undefined;
  if (rawPreviousSnapshot === null) {
    previousSnapshot = null;
  } else if (rawPreviousSnapshot !== undefined) {
    previousSnapshot = assertValidQuest(rawPreviousSnapshot);
  }
  const rawIdempotencyKey = revisionRecord['idempotencyKey'];
  const idempotencyKey =
    rawIdempotencyKey === undefined
      ? undefined
      : assertText(rawIdempotencyKey, 'revision.idempotencyKey', 3, 128);

  return {
    id: parseRevisionId(revisionRecord['id']),
    schemaVersion,
    questId,
    revision,
    action: assertEnum(
      revisionRecord['action'],
      QUEST_REVISION_ACTIONS,
      'revision.action',
    ),
    actorMemberId: parseMemberId(revisionRecord['actorMemberId']),
    recordedAt: parseIsoDateTime(
      revisionRecord['recordedAt'],
      'revision.recordedAt',
    ),
    snapshot,
    ...(reason === undefined ? {} : { reason }),
    ...(previousSnapshot === undefined ? {} : { previousSnapshot }),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  };
}

export function assertValidQuestTransitionRequest(
  value: unknown,
): QuestTransitionRequest {
  const request = assertRecord(value, 'transition');
  const type = assertEnum(
    request['type'],
    QUEST_ACTION_TYPES,
    'transition.type',
  );

  switch (type) {
    case 'start':
      return { type };
    case 'complete': {
      const note = assertOptionalText(request['note'], 'transition.note', 2000);
      return note === undefined ? { type } : { type, note };
    }
    case 'dispute':
      return {
        type,
        reason: assertText(request['reason'], 'transition.reason', 1, 1000),
      };
    case 'resolve-dispute':
      return {
        type,
        reason: assertText(request['reason'], 'transition.reason', 1, 1000),
        outcome: assertEnum(
          request['outcome'],
          DISPUTE_RESOLUTION_OUTCOMES,
          'transition.outcome',
        ),
      };
  }
}

export function assertValidQuestAction(value: unknown): QuestAction {
  const action = assertRecord(value, 'questAction');
  const type = assertEnum(
    action['type'],
    QUEST_ACTION_TYPES,
    'questAction.type',
  );
  const actorMemberId = parseMemberId(action['actorMemberId']);
  const occurredAt = parseIsoDateTime(
    action['occurredAt'],
    'questAction.occurredAt',
  );

  switch (type) {
    case 'start':
      return { type, actorMemberId, occurredAt };
    case 'complete': {
      const note = assertOptionalText(action['note'], 'questAction.note', 2000);
      return note === undefined
        ? { type, actorMemberId, occurredAt }
        : { type, actorMemberId, occurredAt, note };
    }
    case 'dispute':
      return {
        type,
        actorMemberId,
        occurredAt,
        reason: assertText(action['reason'], 'questAction.reason', 1, 1000),
      };
    case 'resolve-dispute':
      return {
        type,
        actorMemberId,
        occurredAt,
        reason: assertText(action['reason'], 'questAction.reason', 1, 1000),
        outcome: assertEnum(
          action['outcome'],
          DISPUTE_RESOLUTION_OUTCOMES,
          'questAction.outcome',
        ),
      };
  }
}
