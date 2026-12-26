import {
  AuthenticationError,
  IDENTITY_PROVIDERS,
  assertEnum,
  assertText,
  type IdentityProvider,
  type VerifiedIdentity,
} from '@peterjokumsen/family-quest/domain';

export const SWA_CLIENT_PRINCIPAL_HEADER = 'x-ms-client-principal';

export interface VerifiedPrincipal extends VerifiedIdentity {
  readonly userDetails: string;
}

export function encodeSwaClientPrincipal(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
}

export function parseSwaClientPrincipal(
  headerValue: string | undefined,
): VerifiedPrincipal {
  if (typeof headerValue !== 'string' || headerValue.trim().length === 0) {
    throw new AuthenticationError('A verified platform identity is required.');
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(
      Buffer.from(headerValue, 'base64').toString('utf8'),
    ) as unknown;
  } catch {
    throw new AuthenticationError(
      'The verified platform identity header is malformed.',
    );
  }

  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    Array.isArray(decoded)
  ) {
    throw new AuthenticationError(
      'The verified platform identity header is malformed.',
    );
  }

  const principal = decoded as Record<string, unknown>;
  try {
    return {
      provider: assertEnum(
        principal['identityProvider'],
        IDENTITY_PROVIDERS,
        'identity.provider',
      ) as IdentityProvider,
      subject: assertText(principal['userId'], 'identity.subject', 1, 160),
      userDetails: assertText(
        principal['userDetails'],
        'identity.userDetails',
        1,
        200,
      ),
    };
  } catch {
    throw new AuthenticationError(
      'The verified platform identity header is malformed.',
    );
  }
}
