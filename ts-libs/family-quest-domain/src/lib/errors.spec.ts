import {
  AuthenticationError,
  AuthorizationError,
  DomainValidationError,
  FamilyQuestError,
  IdempotencyConflictError,
  NotFoundError,
  toApiError,
} from './errors';

describe('domain error contracts', () => {
  it('maps each error class to a stable API status and code', () => {
    const validation = new DomainValidationError('bad input', {
      field: 'quest.title',
    });
    expect(validation.name).toBe('DomainValidationError');
    expect(validation.toApiError()).toEqual({
      code: 'validation-error',
      status: 400,
      message: 'bad input',
      details: { field: 'quest.title' },
    });

    expect(new AuthenticationError().toApiError()).toMatchObject({
      code: 'unauthenticated',
      status: 401,
    });
    expect(new AuthenticationError('custom auth').message).toBe('custom auth');

    expect(new AuthorizationError().toApiError()).toMatchObject({
      code: 'forbidden',
      status: 403,
    });
    expect(new AuthorizationError('custom authz').message).toBe('custom authz');

    expect(new NotFoundError('quest', 'quest-missing').toApiError()).toEqual({
      code: 'not-found',
      status: 404,
      message: "quest 'quest-missing' was not found.",
      details: { resource: 'quest', id: 'quest-missing' },
    });

    expect(new IdempotencyConflictError().toApiError()).toEqual({
      code: 'idempotency-conflict',
      status: 409,
      message: 'The idempotency key was already used for a different request.',
    });
  });

  it('serializes errors without leaking unknown internal details', () => {
    const base = new FamilyQuestError('internal-error', 'safe message');
    expect(base.toApiError()).toEqual({
      code: 'internal-error',
      status: 500,
      message: 'safe message',
    });
    expect(toApiError(base)).toEqual(base.toApiError());
    expect(toApiError(new Error('sensitive internal detail'))).toEqual({
      code: 'internal-error',
      status: 500,
      message: 'An unexpected server error occurred.',
    });
  });
});
