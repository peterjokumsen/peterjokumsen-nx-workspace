export type GoogleServiceAccountEnvironment = 'staging' | 'production';

export interface GoogleServiceAccount {
  readonly clientEmail: string;
  readonly privateKey: string;
  readonly projectId?: string;
}

export class GoogleCredentialError extends Error {
  readonly status = 500;
  constructor(message = 'Google credentials are unavailable or invalid') {
    super(message);
    this.name = 'GoogleCredentialError';
  }
}

export function resolveGoogleServiceAccountJson(
  raw: string | undefined,
  expectedEnvironment: GoogleServiceAccountEnvironment,
  configuredEnvironment: string | undefined,
): GoogleServiceAccount {
  if (!raw || raw.trim() === '') {
    throw new GoogleCredentialError();
  }
  if (configuredEnvironment !== expectedEnvironment) {
    throw new GoogleCredentialError();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GoogleCredentialError();
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new GoogleCredentialError();
  }
  const obj = parsed as Record<string, unknown>;
  const clientEmail = obj['client_email'];
  const privateKey = obj['private_key'];
  if (typeof clientEmail !== 'string' || clientEmail.trim() === '') {
    throw new GoogleCredentialError();
  }
  if (typeof privateKey !== 'string' || privateKey.trim() === '') {
    throw new GoogleCredentialError();
  }
  return {
    clientEmail,
    privateKey,
    projectId:
      typeof obj['project_id'] === 'string' ? obj['project_id'] : undefined,
  };
}

export function readGoogleServiceAccountFromEnv(
  expectedEnvironment: GoogleServiceAccountEnvironment,
): GoogleServiceAccount {
  return resolveGoogleServiceAccountJson(
    process.env['GOOGLE_SERVICE_ACCOUNT_JSON'],
    expectedEnvironment,
    process.env['GOOGLE_SERVICE_ACCOUNT_ENV'],
  );
}

import { createSign } from 'node:crypto';

export function signServiceAccountJwt(
  account: GoogleServiceAccount,
  scope: string,
  audience = 'https://oauth2.googleapis.com/token',
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(
    JSON.stringify({ alg: 'RS256', typ: 'JWT' }),
  ).toString('base64url');
  const claims = Buffer.from(
    JSON.stringify({
      iss: account.clientEmail,
      scope,
      aud: audience,
      iat: now,
      exp: now + 3600,
    }),
  ).toString('base64url');
  const signingInput = `${header}.${claims}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(account.privateKey, 'base64url');
  return `${signingInput}.${signature}`;
}

export async function exchangeServiceAccountToken(
  jwt: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: jwt,
  });
  const response = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!response.ok) {
    throw new GoogleCredentialError();
  }
  const json = (await response.json()) as { access_token?: string };
  if (typeof json.access_token !== 'string' || json.access_token === '') {
    throw new GoogleCredentialError();
  }
  return json.access_token;
}
