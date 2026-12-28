import type { AuthenticatedActor } from './authorization';
import { DomainValidationError } from './errors';
import {
  buildRequestId,
  parseIdempotencyKey,
  parseMemberId,
  parseRevisionId,
  type IdempotencyKey,
  type MemberId,
  type RequestId,
} from './ids';
import {
  DISPUTE_RESOLUTION_OUTCOMES,
  REQUEST_ENTITY_TYPES,
  REQUEST_TYPES,
  type RequestEntityType,
  type RequestType,
} from './models';
import {
  assertEnum,
  assertNonNegativeInteger,
  assertOptionalText,
  assertRecord,
  assertStableIdText,
  assertText,
  parseIsoDate,
} from './validation';

export const REQUEST_SUBMISSION_KEYS = [
  'idempotencyKey',
  'type',
  'targetEntityId',
  'targetVersion',
  'payload',
] as const;

export const QUEST_EDIT_FIELDS = [
  'title',
  'objective',
  'description',
  'dueDate',
  'reward',
  'sourceBlockId',
  'sourceNote',
] as const;

export const CHARACTER_EDIT_FIELDS = [
  'name',
  'title',
  'class',
  'summary',
  'signatureAbility',
  'equipment',
  'comicWeakness',
  'visualContinuity',
  'personalQuest',
  'canonStatus',
  'sourceBlockId',
  'memberId',
] as const;

const FIELD_MAX_LENGTHS: Readonly<Record<string, number>> = {
  title: 2000,
  description: 5000,
  objective: 2000,
  reward: 2000,
  sourceBlockId: 200,
  sourceNote: 2000,
  name: 80,
  class: 500,
  summary: 5000,
  signatureAbility: 2000,
  equipment: 2000,
  comicWeakness: 2000,
  visualContinuity: 2000,
  personalQuest: 2000,
  canonStatus: 200,
  memberId: 80,
  displayName: 80,
};

export interface ValidatedRequestSubmission {
  readonly id: RequestId;
  readonly idempotencyKey: IdempotencyKey;
  readonly type: RequestType;
  readonly targetEntityId?: string;
  readonly targetVersion?: number;
  readonly payload: Record<string, unknown>;
}

function rejectUnknownKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new DomainValidationError(`${field}.${key} is not supported.`, {
        field: `${field}.${key}`,
      });
    }
  }
}

function validateEditValue(
  key: string,
  value: unknown,
  field: string,
): string | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new DomainValidationError(`${field} must be a string or null.`, {
      field,
    });
  }
  const maxLength = FIELD_MAX_LENGTHS[key] ?? 5000;
  if (value.length > maxLength) {
    throw new DomainValidationError(
      `${field} must be at most ${maxLength} characters.`,
      { field },
    );
  }
  if (key === 'memberId') {
    return value === '' ? null : assertStableIdText(value, field);
  }
  return value;
}

function validateContentChanges(
  entityType: RequestEntityType,
  value: unknown,
): Record<string, string | null> {
  const changes = assertRecord(value, 'request.payload.changes');
  const allowed =
    entityType === 'quest' ? QUEST_EDIT_FIELDS : CHARACTER_EDIT_FIELDS;
  rejectUnknownKeys(changes, allowed, 'request.payload.changes');
  const entries = Object.entries(changes);
  if (entries.length === 0) {
    throw new DomainValidationError(
      'request.payload.changes must contain at least one field.',
      { field: 'request.payload.changes' },
    );
  }
  const normalized: Record<string, string | null> = {};
  for (const [key, raw] of entries) {
    const field = `request.payload.changes.${key}`;
    const validated = validateEditValue(key, raw, field);
    if (key === 'dueDate' && validated !== null && validated !== '') {
      parseIsoDate(validated, field);
    }
    if (
      (key === 'title' || key === 'description' || key === 'name') &&
      (validated === null || validated.trim().length === 0)
    ) {
      throw new DomainValidationError(`${field} must not be blank.`, {
        field,
      });
    }
    normalized[key] = validated;
  }
  return normalized;
}

function validateQuestCreatePayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  rejectUnknownKeys(
    payload,
    [
      'title',
      'description',
      'objective',
      'dueDate',
      'reward',
      'sourceBlockId',
      'sourceNote',
    ],
    'request.payload',
  );
  const title = assertText(payload['title'], 'request.payload.title', 1, 120);
  const description = assertText(
    payload['description'],
    'request.payload.description',
    1,
    2000,
  );
  return {
    title,
    description,
    objective: assertOptionalText(
      payload['objective'],
      'request.payload.objective',
      2000,
    ),
    dueDate:
      payload['dueDate'] === undefined
        ? undefined
        : parseIsoDate(payload['dueDate'], 'request.payload.dueDate'),
    reward: assertOptionalText(
      payload['reward'],
      'request.payload.reward',
      2000,
    ),
    sourceBlockId: assertOptionalText(
      payload['sourceBlockId'],
      'request.payload.sourceBlockId',
      200,
    ),
    sourceNote: assertOptionalText(
      payload['sourceNote'],
      'request.payload.sourceNote',
      2000,
    ),
  };
}

function validatePayload(
  type: RequestType,
  payloadValue: unknown,
): Record<string, unknown> {
  const payload = assertRecord(payloadValue, 'request.payload');
  switch (type) {
    case 'quest.create':
      return validateQuestCreatePayload(payload);
    case 'content.edit': {
      rejectUnknownKeys(payload, ['entityType', 'changes'], 'request.payload');
      const entityType = assertEnum(
        payload['entityType'],
        REQUEST_ENTITY_TYPES,
        'request.payload.entityType',
      );
      return {
        entityType,
        changes: validateContentChanges(entityType, payload['changes']),
      };
    }
    case 'content.revert': {
      rejectUnknownKeys(
        payload,
        ['entityType', 'revisionId'],
        'request.payload',
      );
      assertEnum(
        payload['entityType'],
        ['quest'] as const,
        'request.payload.entityType',
      );
      return {
        entityType: 'quest',
        revisionId: parseRevisionId(payload['revisionId']),
      };
    }
    case 'quest.start':
      rejectUnknownKeys(payload, [], 'request.payload');
      return {};
    case 'quest.complete':
      rejectUnknownKeys(payload, ['note'], 'request.payload');
      return {
        note: assertOptionalText(payload['note'], 'request.payload.note', 2000),
      };
    case 'quest.dispute':
      rejectUnknownKeys(payload, ['reason'], 'request.payload');
      return {
        reason: assertText(
          payload['reason'],
          'request.payload.reason',
          1,
          1000,
        ),
      };
    case 'quest.resolve-dispute': {
      rejectUnknownKeys(payload, ['reason', 'outcome'], 'request.payload');
      return {
        reason: assertText(
          payload['reason'],
          'request.payload.reason',
          1,
          1000,
        ),
        outcome: assertEnum(
          payload['outcome'],
          DISPUTE_RESOLUTION_OUTCOMES,
          'request.payload.outcome',
        ),
      };
    }
    case 'profile.edit': {
      rejectUnknownKeys(payload, ['displayName', 'title'], 'request.payload');
      return {
        displayName: assertText(
          payload['displayName'],
          'request.payload.displayName',
          1,
          80,
        ),
        title: assertOptionalText(
          payload['title'],
          'request.payload.title',
          60,
        ),
      };
    }
  }
}

function validateSubmissionTarget(
  type: RequestType,
  request: Record<string, unknown>,
  actorId: ReturnType<typeof parseMemberId>,
): {
  readonly targetEntityId?: string;
  readonly targetVersion?: number;
} {
  const rawTarget = request['targetEntityId'];
  const targetEntityId =
    rawTarget === undefined
      ? undefined
      : assertStableIdText(rawTarget, 'request.targetEntityId');
  const targetVersion =
    request['targetVersion'] === undefined
      ? undefined
      : assertNonNegativeInteger(
          request['targetVersion'],
          'request.targetVersion',
        );
  if (type === 'quest.create') {
    if (targetEntityId !== undefined || targetVersion !== undefined) {
      throw new DomainValidationError(
        'quest.create must not specify a target entity or version.',
        { field: 'request.targetEntityId' },
      );
    }
    return {};
  }
  if (targetEntityId === undefined) {
    throw new DomainValidationError(
      `${type} requires request.targetEntityId.`,
      { field: 'request.targetEntityId' },
    );
  }
  if (type === 'profile.edit') {
    if (targetEntityId !== String(actorId)) {
      throw new DomainValidationError(
        'profile.edit may only target the authenticated member.',
        { field: 'request.targetEntityId' },
      );
    }
    if (targetVersion !== undefined) {
      throw new DomainValidationError(
        'profile.edit does not accept request.targetVersion.',
        { field: 'request.targetVersion' },
      );
    }
  }
  return {
    targetEntityId,
    ...(targetVersion === undefined ? {} : { targetVersion }),
  };
}

export function validateRequestSubmission(
  actor: AuthenticatedActor,
  value: unknown,
): ValidatedRequestSubmission {
  const request = assertRecord(value, 'request');
  rejectUnknownKeys(request, REQUEST_SUBMISSION_KEYS, 'request');
  const idempotencyKey = parseIdempotencyKey(request['idempotencyKey']);
  const type = assertEnum(request['type'], REQUEST_TYPES, 'request.type');
  const payload = validatePayload(type, request['payload']);
  const actorId = parseMemberId(actor.memberId);
  const target = validateSubmissionTarget(type, request, actorId);
  return {
    id: buildRequestId(actorId, String(idempotencyKey)),
    idempotencyKey,
    type,
    ...target,
    payload,
  };
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort((left, right) => left.localeCompare(right))
        .filter((key) => record[key] !== undefined)
        .map((key) => [key, canonicalize(record[key])]),
    );
  }
  return value;
}

export function stableRequestJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function requestsMatch(
  existing: {
    readonly id: string;
    readonly requesterId: string;
    readonly type: string;
    readonly targetEntityId?: string;
    readonly targetVersion?: number;
    readonly payload: Record<string, unknown>;
    readonly idempotencyKey: string;
  },
  submission: ValidatedRequestSubmission,
  requesterId: MemberId,
): boolean {
  return (
    existing.id === String(submission.id) &&
    existing.requesterId === String(requesterId) &&
    existing.type === submission.type &&
    existing.targetEntityId === submission.targetEntityId &&
    existing.targetVersion === submission.targetVersion &&
    existing.idempotencyKey === String(submission.idempotencyKey) &&
    stableRequestJson(existing.payload) ===
      stableRequestJson(submission.payload)
  );
}

export function assertQuestTargetExists(
  questIds: readonly string[],
  id: string,
): void {
  if (!questIds.includes(id)) {
    throw new DomainValidationError(`Quest '${id}' was not found.`, {
      field: 'request.targetEntityId',
    });
  }
}

export function assertCharacterTargetExists(
  characterIds: readonly string[],
  id: string,
): void {
  if (!characterIds.includes(id)) {
    throw new DomainValidationError(`Character '${id}' was not found.`, {
      field: 'request.targetEntityId',
    });
  }
}

export function assertRevertibleRevision(
  revisions: readonly {
    readonly id: string;
    readonly entityType: string;
    readonly entityId: string;
    readonly snapshot: Record<string, unknown> | null;
  }[],
  targetQuestId: string,
  revisionId: string,
): void {
  const revision = revisions.find((candidate) => candidate.id === revisionId);
  if (revision?.entityType !== 'quest' || revision.entityId !== targetQuestId) {
    throw new DomainValidationError('Revision was not found for the quest.', {
      field: 'request.payload.revisionId',
    });
  }
  if (revision.snapshot === null) {
    throw new DomainValidationError(
      'Historical revisions without a snapshot cannot be reverted.',
      { field: 'request.payload.revisionId' },
    );
  }
}

export function assertTargetVersion(
  currentRevision: number,
  targetVersion: number | undefined,
): void {
  if (targetVersion !== undefined && targetVersion !== currentRevision) {
    throw new DomainValidationError('Request target revision is stale.', {
      field: 'request.targetVersion',
    });
  }
}
