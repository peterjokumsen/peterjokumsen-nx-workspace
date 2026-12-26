import { AuthenticationError } from '@peterjokumsen/family-quest/domain';
import {
  SWA_CLIENT_PRINCIPAL_HEADER,
  encodeSwaClientPrincipal,
  parseSwaClientPrincipal,
} from './identity';

describe('SWA client principal parsing', () => {
  it('returns a verified provider and subject while ignoring client roles', () => {
    expect(SWA_CLIENT_PRINCIPAL_HEADER).toBe('x-ms-client-principal');
    expect(
      parseSwaClientPrincipal(
        encodeSwaClientPrincipal({
          identityProvider: 'github',
          userId: 'synthetic-user-1',
          userDetails: 'Synthetic User',
          userRoles: ['admin', 'authenticated'],
          claims: [{ typ: 'fake', val: 'admin' }],
        }),
      ),
    ).toEqual({
      provider: 'github',
      subject: 'synthetic-user-1',
      userDetails: 'Synthetic User',
    });
    expect(
      parseSwaClientPrincipal(
        encodeSwaClientPrincipal({
          identityProvider: 'microsoft-entra',
          userId: 'synthetic-user-2',
          userDetails: 'Synthetic Entra User',
        }),
      ),
    ).toEqual({
      provider: 'microsoft-entra',
      subject: 'synthetic-user-2',
      userDetails: 'Synthetic Entra User',
    });
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['blank', '   '],
    ['invalid base64/json', 'not-valid-json'],
    ['null payload', encodeSwaClientPrincipal(null)],
    ['array payload', encodeSwaClientPrincipal([])],
    ['string payload', encodeSwaClientPrincipal('synthetic')],
    [
      'unsupported provider',
      encodeSwaClientPrincipal({
        identityProvider: 'google',
        userId: 'synthetic-user',
        userDetails: 'Synthetic User',
      }),
    ],
    [
      'missing subject',
      encodeSwaClientPrincipal({
        identityProvider: 'github',
        userId: '',
        userDetails: 'Synthetic User',
      }),
    ],
    [
      'missing details',
      encodeSwaClientPrincipal({
        identityProvider: 'github',
        userId: 'synthetic-user',
      }),
    ],
  ])('rejects malformed identity: %s', (_name, header) => {
    expect(() => parseSwaClientPrincipal(header)).toThrow(AuthenticationError);
  });
});
