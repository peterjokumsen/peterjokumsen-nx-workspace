import { createHash } from 'node:crypto';
import { defaultInvitationTokenGenerator, hashInvitationToken } from './tokens';

describe('invitation tokens', () => {
  it('hashes raw invitation tokens as lowercase SHA-256 hex', () => {
    expect(hashInvitationToken('synthetic-token')).toBe(
      createHash('sha256').update('synthetic-token').digest('hex'),
    );
    expect(hashInvitationToken('synthetic-token')).toMatch(/^[a-f0-9]{64}$/);
  });

  it('generates high-entropy base64url tokens by default', () => {
    const first = defaultInvitationTokenGenerator();
    const second = defaultInvitationTokenGenerator();
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
  });
});
