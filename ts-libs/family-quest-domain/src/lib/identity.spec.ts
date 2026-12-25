import { DomainValidationError } from './errors';
import { assertVerifiedIdentity, verifiedIdentityKey } from './identity';

describe('verified identity helpers', () => {
  it('validates and keys verified identities', () => {
    const identity = { provider: 'github' as const, subject: 'synthetic-user' };
    expect(assertVerifiedIdentity(identity)).toEqual(identity);
    expect(verifiedIdentityKey(identity)).toBe('github:synthetic-user');
  });

  it('rejects malformed identities', () => {
    expect(() => assertVerifiedIdentity(null)).toThrow(DomainValidationError);
    expect(() =>
      assertVerifiedIdentity({ provider: 'other', subject: 'x' }),
    ).toThrow(DomainValidationError);
    expect(() =>
      assertVerifiedIdentity({ provider: 'github', subject: '' }),
    ).toThrow(DomainValidationError);
  });
});
