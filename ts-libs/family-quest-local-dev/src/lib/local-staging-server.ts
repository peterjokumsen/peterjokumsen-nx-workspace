import {
  createFamilyQuestApi,
  encodeSwaClientPrincipal,
  SWA_CLIENT_PRINCIPAL_HEADER,
  type FamilyQuestApi,
} from '@peterjokumsen/family-quest/api';
import type {
  Clock,
  FamilyQuestRepository,
} from '@peterjokumsen/family-quest/domain';
import {
  createFamilyQuestRuntimeVerifier,
  createVerifiedFamilyQuestRepositoryV2,
  exchangeServiceAccountToken,
  GoogleDriveHttpTransport,
  GoogleSheetsHttpTransport,
  signServiceAccountJwt,
  type FamilyQuestRuntimeVerifier,
  type GoogleDriveTransport,
  type GoogleServiceAccount,
  type GoogleSheetsTransport,
} from '@peterjokumsen/family-quest/sheets';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  formatLocalStagingStartupError,
  loadLocalStagingConfiguration,
  LocalStagingConfigurationError,
  type LoadedLocalStagingConfiguration,
  type LocalStagingIdentity,
} from './local-staging-config';

export const GOOGLE_SHEETS_READONLY_SCOPE =
  'https://www.googleapis.com/auth/spreadsheets.readonly';
export const GOOGLE_DRIVE_READONLY_SCOPE =
  'https://www.googleapis.com/auth/drive.readonly';
export const DEFAULT_LOCAL_API_HOST = '127.0.0.1';
export const DEFAULT_LOCAL_API_PORT = 3333;
const MAX_REQUEST_BODY_BYTES = 1024 * 1024;

export class LocalStagingStartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalStagingStartupError';
  }
}

export interface LocalStagingRuntime {
  readonly api: FamilyQuestApi;
  readonly repository: FamilyQuestRepository;
  readonly verifier: FamilyQuestRuntimeVerifier;
  readonly sheetsTransport: GoogleSheetsTransport;
  readonly driveTransport: GoogleDriveTransport;
  readonly localIdentity: LocalStagingIdentity;
}

export interface CreateLocalStagingRuntimeOptions {
  readonly loadedConfig: LoadedLocalStagingConfiguration;
  readonly fetchImpl?: typeof fetch;
  readonly clock?: Clock;
}

function createReadOnlyTokenFactory(
  account: GoogleServiceAccount,
  scope: string,
  fetchImpl: typeof fetch,
): () => Promise<string> {
  let cached: Promise<string> | undefined;
  return () => {
    if (cached === undefined) {
      cached = (async () => {
        const jwt = signServiceAccountJwt(account, scope);
        return exchangeServiceAccountToken(jwt, fetchImpl);
      })().catch((error: unknown) => {
        cached = undefined;
        throw error;
      });
    }
    return cached;
  };
}

export function createLocalStagingRuntime(
  options: CreateLocalStagingRuntimeOptions,
): LocalStagingRuntime {
  const { loadedConfig } = options;
  if (
    loadedConfig.config.environment !== 'staging' ||
    loadedConfig.config.repository !== 'google-staging'
  ) {
    throw new LocalStagingConfigurationError(
      'Staging local development requires explicit staging configuration.',
    );
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const sheetsTokenFactory = createReadOnlyTokenFactory(
    loadedConfig.serviceAccount,
    GOOGLE_SHEETS_READONLY_SCOPE,
    fetchImpl,
  );
  const driveTokenFactory = createReadOnlyTokenFactory(
    loadedConfig.serviceAccount,
    GOOGLE_DRIVE_READONLY_SCOPE,
    fetchImpl,
  );
  const sheetsTransport = new GoogleSheetsHttpTransport({
    spreadsheetId: loadedConfig.config.spreadsheetId,
    environment: 'staging',
    fetchImpl,
    accessTokenFactory: sheetsTokenFactory,
  });
  const driveTransport = new GoogleDriveHttpTransport({
    environment: 'staging',
    fetchImpl,
    accessTokenFactory: driveTokenFactory,
  });
  const verifier = createFamilyQuestRuntimeVerifier({
    config: {
      environment: 'staging',
      spreadsheetId: loadedConfig.config.spreadsheetId,
      schemaAssetFileId: loadedConfig.config.schemaAssetFileId,
      schemaAssetFolderId: loadedConfig.config.schemaAssetFolderId,
      ...(loadedConfig.config.assetsFolderId === undefined
        ? {}
        : { assetsFolderId: loadedConfig.config.assetsFolderId }),
      ...(loadedConfig.config.expectedSchemaDigest === undefined
        ? {}
        : {
            expectedSchemaDigest: loadedConfig.config.expectedSchemaDigest,
          }),
    },
    sheetsTransport,
    driveTransport,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  const repository = createVerifiedFamilyQuestRepositoryV2(
    {
      transport: sheetsTransport,
      spreadsheetId: loadedConfig.config.spreadsheetId,
      environment: 'staging',
      activation: 'enabled',
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      // Deliberately no serializer: reads work, all mutation paths fail closed.
    },
    verifier,
  );
  const api = createFamilyQuestApi({
    repository,
    trustedIngress: true,
    allowSyntheticIdentities:
      loadedConfig.config.localIdentity.subject.startsWith('synthetic-'),
  });
  return {
    api,
    repository,
    verifier,
    sheetsTransport,
    driveTransport,
    localIdentity: loadedConfig.config.localIdentity,
  };
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (address === undefined) {
    return false;
  }
  const normalized = address.startsWith('::ffff:')
    ? address.slice('::ffff:'.length)
    : address;
  return (
    normalized === '::1' ||
    normalized === '127.0.0.1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)
  );
}

export function isLoopbackHost(host: string): boolean {
  return (
    host === 'localhost' ||
    host === '::1' ||
    host === '127.0.0.1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

function writeJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  if (response.writableEnded) {
    return;
  }
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(body));
}

function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    request.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.byteLength;
      if (total > MAX_REQUEST_BODY_BYTES) {
        reject(new Error('Request body too large.'));
        request.destroy();
        return;
      }
      chunks.push(buffer);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', (error) => reject(error));
  });
}

function localPrincipalHeader(identity: LocalStagingIdentity): string {
  return encodeSwaClientPrincipal({
    identityProvider: identity.provider,
    userId: identity.subject,
    userDetails: identity.userDetails,
    userRoles: ['authenticated'],
  });
}

function requestHeaders(
  request: IncomingMessage,
  identity: LocalStagingIdentity,
): Record<string, string | undefined> {
  const headers: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(request.headers)) {
    if (key.toLowerCase() === SWA_CLIENT_PRINCIPAL_HEADER) {
      continue;
    }
    headers[key] = Array.isArray(value) ? value.join(', ') : value;
  }
  headers[SWA_CLIENT_PRINCIPAL_HEADER] = localPrincipalHeader(identity);
  return headers;
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  api: FamilyQuestApi,
  identity: LocalStagingIdentity,
): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Pragma', 'no-cache');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');

  if (!isLoopbackAddress(request.socket.remoteAddress)) {
    writeJson(response, 403, {
      error: {
        code: 'forbidden',
        status: 403,
        message: 'Local staging backend accepts loopback connections only.',
      },
    });
    return;
  }

  let url: URL;
  try {
    url = new URL(request.url ?? '/', 'http://127.0.0.1');
  } catch {
    writeJson(response, 400, {
      error: {
        code: 'validation-error',
        status: 400,
        message: 'Request URL is invalid.',
      },
    });
    return;
  }

  const method = (request.method ?? 'GET').toUpperCase();
  if (method === 'GET' && url.pathname === '/healthz') {
    writeJson(response, 200, {
      status: 'ok',
      mode: 'staging',
      repository: 'google-staging',
      writeMode: 'read-only',
    });
    return;
  }
  if (!url.pathname.startsWith('/api/')) {
    writeJson(response, 404, {
      error: {
        code: 'not-found',
        status: 404,
        message: 'Route not found.',
      },
    });
    return;
  }

  let body: unknown;
  if (method !== 'GET' && method !== 'HEAD') {
    let rawBody: Buffer;
    try {
      rawBody = await readRequestBody(request);
    } catch {
      writeJson(response, 413, {
        error: {
          code: 'validation-error',
          status: 413,
          message: 'Request body is too large or unreadable.',
        },
      });
      return;
    }
    if (rawBody.byteLength > 0) {
      try {
        body = JSON.parse(rawBody.toString('utf8')) as unknown;
      } catch {
        writeJson(response, 400, {
          error: {
            code: 'validation-error',
            status: 400,
            message: 'Request body must be valid JSON.',
          },
        });
        return;
      }
    }
  }

  try {
    const apiResponse = await api.handle({
      method,
      path: `${url.pathname}${url.search}`,
      headers: requestHeaders(request, identity),
      ...(body === undefined ? {} : { body }),
    });
    for (const [key, value] of Object.entries(apiResponse.headers ?? {})) {
      response.setHeader(key, value);
    }
    if (apiResponse.body === undefined) {
      response.statusCode = apiResponse.status;
      response.end();
      return;
    }
    writeJson(response, apiResponse.status, apiResponse.body);
  } catch {
    writeJson(response, 500, {
      error: {
        code: 'internal-error',
        status: 500,
        message: 'An unexpected server error occurred.',
      },
    });
  }
}

export interface LocalStagingHttpOptions {
  readonly runtime: LocalStagingRuntime;
  readonly host?: string;
  readonly port?: number;
}

export interface LocalStagingHttpServer {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

export function createLocalStagingHttpServer(
  options: LocalStagingHttpOptions,
): Promise<LocalStagingHttpServer> {
  const host = options.host ?? DEFAULT_LOCAL_API_HOST;
  if (!isLoopbackHost(host)) {
    return Promise.reject(
      new LocalStagingConfigurationError(
        'Local staging backend must bind to a loopback address.',
      ),
    );
  }
  const requestedPort = options.port ?? DEFAULT_LOCAL_API_PORT;
  const server = createServer((request, response) => {
    void handleRequest(
      request,
      response,
      options.runtime.api,
      options.runtime.localIdentity,
    ).catch(() => {
      writeJson(response, 500, {
        error: {
          code: 'internal-error',
          status: 500,
          message: 'An unexpected server error occurred.',
        },
      });
    });
  });
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      if (error.code === 'EADDRINUSE') {
        reject(
          new LocalStagingStartupError(
            'Staging local backend port is already in use. Stop the other process and retry.',
          ),
        );
        return;
      }
      reject(
        new LocalStagingStartupError(
          'Staging local backend could not bind to the loopback address.',
        ),
      );
    };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address() as AddressInfo;
      const actualHost = address.address;
      const actualPort = address.port;
      resolve({
        server,
        host: actualHost,
        port: actualPort,
        url: `http://${actualHost}:${actualPort}`,
        close: () =>
          new Promise<void>((closeResolve, closeReject) => {
            server.close((error) => {
              if (error !== undefined) {
                closeReject(error);
                return;
              }
              closeResolve();
            });
            if (typeof server.closeAllConnections === 'function') {
              server.closeAllConnections();
            }
          }),
      });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(requestedPort, host);
  });
}

export interface StartLocalStagingServerOptions {
  readonly workspaceRoot?: string;
  readonly homeDirectory?: string;
  readonly configPath?: string;
  readonly trustedPolicyPath?: string;
  readonly fetchImpl?: typeof fetch;
  readonly clock?: Clock;
  readonly host?: string;
  readonly port?: number;
}

export interface StartedLocalStagingServer extends LocalStagingRuntime {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

export async function startLocalStagingServer(
  options: StartLocalStagingServerOptions = {},
): Promise<StartedLocalStagingServer> {
  const loadedConfig = loadLocalStagingConfiguration({
    ...(options.workspaceRoot === undefined
      ? {}
      : { workspaceRoot: options.workspaceRoot }),
    ...(options.homeDirectory === undefined
      ? {}
      : { homeDirectory: options.homeDirectory }),
    ...(options.configPath === undefined
      ? {}
      : { configPath: options.configPath }),
    ...(options.trustedPolicyPath === undefined
      ? {}
      : { trustedPolicyPath: options.trustedPolicyPath }),
  });
  const runtime = createLocalStagingRuntime({
    loadedConfig,
    ...(options.fetchImpl === undefined
      ? {}
      : { fetchImpl: options.fetchImpl }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  try {
    await runtime.verifier.verify();
  } catch {
    throw new LocalStagingStartupError(
      'Family Quest staging resources failed startup verification. Check staging credentials, schema compatibility and configured resource targets.',
    );
  }
  let server: LocalStagingHttpServer;
  try {
    server = await createLocalStagingHttpServer({
      runtime,
      ...(options.host === undefined ? {} : { host: options.host }),
      ...(options.port === undefined ? {} : { port: options.port }),
    });
  } catch (error) {
    if (
      error instanceof LocalStagingStartupError ||
      error instanceof LocalStagingConfigurationError
    ) {
      throw error;
    }
    throw new LocalStagingStartupError(
      'Family Quest staging local backend failed to start.',
    );
  }
  return {
    ...runtime,
    host: server.host,
    port: server.port,
    url: server.url,
    close: server.close,
  };
}

export function formatStartupFailure(error: unknown): string {
  if (
    error instanceof LocalStagingConfigurationError ||
    error instanceof LocalStagingStartupError
  ) {
    return error.message;
  }
  return formatLocalStagingStartupError(error);
}
