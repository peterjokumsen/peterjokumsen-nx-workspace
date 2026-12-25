import type { IdentityProvider } from './models';
import { validateIdentity } from './validation';

export interface VerifiedIdentity {
  readonly provider: IdentityProvider;
  readonly subject: string;
}

export function assertVerifiedIdentity(value: unknown): VerifiedIdentity {
  return validateIdentity(value);
}

export function verifiedIdentityKey(identity: VerifiedIdentity): string {
  const validated = assertVerifiedIdentity(identity);
  return `${validated.provider}:${validated.subject}`;
}
