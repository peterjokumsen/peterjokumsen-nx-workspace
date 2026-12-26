import { createHash, randomBytes } from 'node:crypto';

export type InvitationTokenGenerator = () => string;

export const defaultInvitationTokenGenerator: InvitationTokenGenerator = () =>
  randomBytes(32).toString('base64url');

export function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
