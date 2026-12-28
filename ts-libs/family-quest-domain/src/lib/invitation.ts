import {
  AuthenticationError,
  AuthorizationError,
  DomainValidationError,
} from './errors';
import type { VerifiedIdentity } from './identity';
import { IDENTITY_PROVIDERS, MEMBER_ROLES, type Invitation } from './models';
import {
  assertEnum,
  assertSha256Hex,
  assertText,
  parseIsoDateTime,
} from './validation';

export interface ValidatedCreateInvitationInput {
  readonly recipientLabel: string;
  readonly recipientIdentityProvider: 'github' | 'microsoft-entra';
  readonly recipientIdentitySubject: string;
  readonly role: 'member' | 'admin';
  readonly tokenHash: string;
  readonly expiresAt: ReturnType<typeof parseIsoDateTime>;
}

export function validateCreateInvitationInput(input: {
  readonly recipientLabel: string;
  readonly recipientIdentityProvider: 'github' | 'microsoft-entra';
  readonly recipientIdentitySubject: string;
  readonly role: 'member' | 'admin';
  readonly tokenHash: string;
  readonly expiresAt: string;
}): ValidatedCreateInvitationInput {
  return {
    recipientLabel: assertText(
      input.recipientLabel,
      'invitation.recipientLabel',
      1,
      80,
    ),
    recipientIdentityProvider: assertEnum(
      input.recipientIdentityProvider,
      IDENTITY_PROVIDERS,
      'invitation.recipientIdentityProvider',
    ),
    recipientIdentitySubject: assertText(
      input.recipientIdentitySubject,
      'invitation.recipientIdentitySubject',
      1,
      160,
    ),
    role: assertEnum(input.role, MEMBER_ROLES, 'invitation.role'),
    tokenHash: assertSha256Hex(input.tokenHash, 'invitation.tokenHash'),
    expiresAt: parseIsoDateTime(input.expiresAt, 'invitation.expiresAt'),
  };
}

export function assertClaimableInvitation(
  invitation: Invitation | undefined,
  identity: VerifiedIdentity,
  tokenHash: string,
  acceptedAt: string,
): void {
  if (invitation === undefined) {
    throw new DomainValidationError('Invitation was not found.', {
      field: 'invitation.id',
    });
  }
  if (invitation.status === 'revoked') {
    throw new AuthorizationError('Invitation has been revoked.');
  }
  if (invitation.status === 'accepted') {
    throw new AuthorizationError('Invitation has already been accepted.');
  }
  if (
    invitation.recipientIdentityProvider === undefined ||
    invitation.recipientIdentitySubject === undefined
  ) {
    throw new AuthorizationError(
      'Invitation has no verified recipient identity binding.',
    );
  }
  if (
    invitation.recipientIdentityProvider !== identity.provider ||
    invitation.recipientIdentitySubject !== identity.subject
  ) {
    throw new AuthorizationError(
      'Invitation is bound to a different recipient.',
    );
  }
  if (invitation.tokenHash !== tokenHash) {
    throw new AuthenticationError('Invitation token is invalid.');
  }
  if (Date.parse(invitation.expiresAt) <= Date.parse(acceptedAt)) {
    throw new AuthenticationError('Invitation token is invalid or expired.');
  }
}
