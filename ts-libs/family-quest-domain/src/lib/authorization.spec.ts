import {
  assertActiveMember,
  assertAdmin,
  type AuthenticatedActor,
} from './authorization';
import {
  AuthenticationError,
  AuthorizationError,
  DomainValidationError,
} from './errors';
import { SYNTHETIC_MEMBERS } from './fixtures';
import { parseMemberId } from './ids';

describe('backend-owned authorization policy', () => {
  it('returns the active member for a known active actor', () => {
    const actor: AuthenticatedActor = {
      memberId: parseMemberId('member-rowan'),
    };
    expect(assertActiveMember(SYNTHETIC_MEMBERS, actor).role).toBe('member');
  });

  it('rejects unknown, malformed and revoked actors', () => {
    expect(() =>
      assertActiveMember(SYNTHETIC_MEMBERS, {
        memberId: parseMemberId('member-unknown'),
      }),
    ).toThrow(AuthenticationError);

    expect(() =>
      assertActiveMember(SYNTHETIC_MEMBERS, {
        memberId: parseMemberId('member-casey'),
      }),
    ).toThrow(AuthorizationError);

    expect(() =>
      assertActiveMember(SYNTHETIC_MEMBERS, {
        memberId: 'Bad Actor' as AuthenticatedActor['memberId'],
      }),
    ).toThrow(DomainValidationError);
  });

  it('requires an active admin for admin-only operations', () => {
    const admin = SYNTHETIC_MEMBERS[0];
    const member = SYNTHETIC_MEMBERS[2];

    expect(admin.role).toBe('admin');
    expect(member.role).toBe('member');
    expect(() => assertAdmin(admin)).not.toThrow();
    expect(() => assertAdmin(member)).toThrow(AuthorizationError);
  });
});
