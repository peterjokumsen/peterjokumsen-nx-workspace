import { AuthenticationError, AuthorizationError } from './errors';
import { parseMemberId, type MemberId } from './ids';
import type { Member } from './models';

export interface AuthenticatedActor {
  readonly memberId: MemberId;
}

export function assertActiveMember(
  members: readonly Member[],
  actor: AuthenticatedActor,
): Member {
  const memberId = parseMemberId(actor.memberId);
  const member = members.find((candidate) => candidate.id === memberId);

  if (member === undefined) {
    throw new AuthenticationError(
      'The authenticated actor is not a known member.',
    );
  }
  if (member.status !== 'active') {
    throw new AuthorizationError('Member access has been revoked.');
  }
  return member;
}

export function assertAdmin(member: Member): void {
  if (member.role !== 'admin') {
    throw new AuthorizationError('An active admin role is required.');
  }
}
