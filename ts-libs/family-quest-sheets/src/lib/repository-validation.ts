import {
  AuthenticationError,
  AuthorizationError,
  assertEnum,
  assertSha256Hex,
  assertText,
  parseIsoDateTime,
  type CreateInvitationInput,
  type Invitation,
  type MemberRole,
  type VerifiedIdentity,
} from '@peterjokumsen/family-quest/domain';

export interface ValidatedCreateInvitationInput {
  readonly recipientLabel: string;
  readonly recipientIdentityProvider: 'github' | 'microsoft-entra';
  readonly recipientIdentitySubject: string;
  readonly role: MemberRole;
  readonly tokenHash: string;
  readonly expiresAt: ReturnType<typeof parseIsoDateTime>;
}

export function validateCreateInvitationInput(
  input: CreateInvitationInput,
): ValidatedCreateInvitationInput {
  return {
    recipientLabel: assertText(
      input.recipientLabel,
      'invitation.recipientLabel',
      1,
      80,
    ),
    recipientIdentityProvider: assertEnum(
      input.recipientIdentityProvider,
      ['github', 'microsoft-entra'] as const,
      'invitation.recipientIdentityProvider',
    ),
    recipientIdentitySubject: assertText(
      input.recipientIdentitySubject,
      'invitation.recipientIdentitySubject',
      1,
      160,
    ),
    role: assertEnum(
      input.role,
      ['member', 'admin'] as const,
      'invitation.role',
    ),
    tokenHash: assertSha256Hex(input.tokenHash, 'invitation.tokenHash'),
    expiresAt: parseIsoDateTime(input.expiresAt, 'invitation.expiresAt'),
  };
}

export function assertClaimableInvitation(
  invitation: Invitation,
  identity: VerifiedIdentity,
  tokenHash: string,
  acceptedAt: string,
): void {
  if (invitation.status === 'revoked') {
    throw new AuthorizationError('Invitation has been revoked.');
  }
  if (invitation.status === 'accepted') {
    throw new AuthorizationError('Invitation has already been accepted.');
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
