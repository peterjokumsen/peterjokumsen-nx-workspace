export type FamilyQuestErrorCode =
  | 'validation-error'
  | 'unauthenticated'
  | 'forbidden'
  | 'not-found'
  | 'revision-conflict'
  | 'invalid-transition'
  | 'idempotency-conflict'
  | 'internal-error';

export type DomainErrorDetails = Readonly<
  Record<string, string | number | boolean>
>;

export interface FamilyQuestApiError {
  readonly code: FamilyQuestErrorCode;
  readonly status: number;
  readonly message: string;
  readonly details?: DomainErrorDetails;
}

const ERROR_STATUS: Readonly<Record<FamilyQuestErrorCode, number>> = {
  'validation-error': 400,
  unauthenticated: 401,
  forbidden: 403,
  'not-found': 404,
  'revision-conflict': 409,
  'invalid-transition': 409,
  'idempotency-conflict': 409,
  'internal-error': 500,
};

export class FamilyQuestError extends Error {
  readonly code: FamilyQuestErrorCode;
  readonly status: number;
  readonly details?: DomainErrorDetails;

  constructor(
    code: FamilyQuestErrorCode,
    message: string,
    details?: DomainErrorDetails,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = details;
  }

  toApiError(): FamilyQuestApiError {
    return this.details === undefined
      ? { code: this.code, status: this.status, message: this.message }
      : {
          code: this.code,
          status: this.status,
          message: this.message,
          details: this.details,
        };
  }
}

export class DomainValidationError extends FamilyQuestError {
  constructor(message: string, details?: DomainErrorDetails) {
    super('validation-error', message, details);
  }
}

export class AuthenticationError extends FamilyQuestError {
  constructor(message = 'Authentication is required.') {
    super('unauthenticated', message);
  }
}

export class AuthorizationError extends FamilyQuestError {
  constructor(message = 'The actor is not authorized for this action.') {
    super('forbidden', message);
  }
}

export class NotFoundError extends FamilyQuestError {
  constructor(resource: string, id: string) {
    super('not-found', `${resource} '${id}' was not found.`, {
      resource,
      id,
    });
  }
}

export class RevisionConflictError extends FamilyQuestError {
  constructor(
    entityId: string,
    expectedRevision: number,
    actualRevision: number,
  ) {
    super(
      'revision-conflict',
      `Expected revision ${expectedRevision} for '${entityId}' but found ${actualRevision}.`,
      {
        entityId,
        expectedRevision,
        actualRevision,
      },
    );
  }
}

export class InvalidTransitionError extends FamilyQuestError {
  constructor(from: string, action: string) {
    super(
      'invalid-transition',
      `Cannot apply '${action}' to a quest in '${from}' status.`,
      { from, action },
    );
  }
}

export class IdempotencyConflictError extends FamilyQuestError {
  constructor() {
    super(
      'idempotency-conflict',
      'The idempotency key was already used for a different request.',
    );
  }
}

export function toApiError(error: unknown): FamilyQuestApiError {
  if (error instanceof FamilyQuestError) {
    return error.toApiError();
  }

  return {
    code: 'internal-error',
    status: ERROR_STATUS['internal-error'],
    message: 'An unexpected server error occurred.',
  };
}
