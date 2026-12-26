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
    projectId: typeof obj['project_id'] === 'string' ? obj['project_id'] : undefined,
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
