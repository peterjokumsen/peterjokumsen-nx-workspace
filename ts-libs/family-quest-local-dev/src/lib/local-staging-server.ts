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
  createVerifiedFamilyQuestRepository,
  detectFamilyQuestSchemaLayout,
  exchangeServiceAccountToken,
  FamilyQuestRuntimeConfigurationError,
  GoogleDriveHttpTransport,
  GoogleSheetsHttpTransport,
  SheetsFamilyQuestRepository,
  signServiceAccountJwt,
  type FamilyQuestRuntimeVerifier,
  type FamilyQuestSchemaDetectionReport,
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
    cached ??= (async () => {
      const jwt = signServiceAccountJwt(account, scope);
      return exchangeServiceAccountToken(jwt, fetchImpl);
    })().catch((error: unknown) => {
      cached = undefined;
      throw error;
    });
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
  const repository = createVerifiedFamilyQuestRepository(
    new SheetsFamilyQuestRepository({
      transport: sheetsTransport,
      spreadsheetId: loadedConfig.config.spreadsheetId,
      environment: 'staging',
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      // Deliberately write-disabled: reads work, request/invitation writes fail closed.
      writeEnabled: false,
    }),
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

interface ErrorBody {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

function sendError(response: ServerResponse, error: ErrorBody): void {
  writeJson(response, error.status, {
    error: {
      code: error.code,
      status: error.status,
      message: error.message,
    },
  });
}

function parseRequestUrl(rawUrl: string | undefined): URL | undefined {
  try {
    return new URL(rawUrl ?? '/', 'http://127.0.0.1');
  } catch {
    return undefined;
  }
}

interface ParsedBody {
  readonly body?: unknown;
  readonly failure?: ErrorBody;
}

async function readParsedBody(
  method: string,
  request: IncomingMessage,
): Promise<ParsedBody> {
  if (method === 'GET' || method === 'HEAD') {
    return {};
  }
  let rawBody: Buffer;
  try {
    rawBody = await readRequestBody(request);
  } catch {
    return {
      failure: {
        status: 413,
        code: 'validation-error',
        message: 'Request body is too large or unreadable.',
      },
    };
  }
  if (rawBody.byteLength === 0) {
    return {};
  }
  try {
    return { body: JSON.parse(rawBody.toString('utf8')) as unknown };
  } catch {
    return {
      failure: {
        status: 400,
        code: 'validation-error',
        message: 'Request body must be valid JSON.',
      },
    };
  }
}

async function forwardApiRequest(
  request: IncomingMessage,
  response: ServerResponse,
  api: FamilyQuestApi,
  identity: LocalStagingIdentity,
  method: string,
  url: URL,
  body: unknown,
): Promise<void> {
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
    sendError(response, {
      status: 500,
      code: 'internal-error',
      message: 'An unexpected server error occurred.',
    });
  }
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
    sendError(response, {
      status: 403,
      code: 'forbidden',
      message: 'Local staging backend accepts loopback connections only.',
    });
    return;
  }
  const url = parseRequestUrl(request.url);
  if (url === undefined) {
    sendError(response, {
      status: 400,
      code: 'validation-error',
      message: 'Request URL is invalid.',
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
    sendError(response, {
      status: 404,
      code: 'not-found',
      message: 'Route not found.',
    });
    return;
  }
  const parsedBody = await readParsedBody(method, request);
  if (parsedBody.failure !== undefined) {
    sendError(response, parsedBody.failure);
    return;
  }
  await forwardApiRequest(
    request,
    response,
    api,
    identity,
    method,
    url,
    parsedBody.body,
  );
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

function closeHttpServer(server: Server): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error !== undefined) {
        reject(error);
        return;
      }
      resolve();
    });
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
  });
}

function listenForHttpRequests(
  server: Server,
  host: string,
  port: number,
): Promise<{
  readonly host: string;
  readonly port: number;
  readonly url: string;
}> {
  return new Promise((resolve, reject) => {
    function onError(error: NodeJS.ErrnoException): void {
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
    }
    function onListening(): void {
      server.off('error', onError);
      const address = server.address() as AddressInfo;
      resolve({
        host: address.address,
        port: address.port,
        url: `http://${address.address}:${address.port}`,
      });
    }
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

export async function createLocalStagingHttpServer(
  options: LocalStagingHttpOptions,
): Promise<LocalStagingHttpServer> {
  const host = options.host ?? DEFAULT_LOCAL_API_HOST;
  if (!isLoopbackHost(host)) {
    throw new LocalStagingConfigurationError(
      'Local staging backend must bind to a loopback address.',
    );
  }
  const server = createServer((request, response) => {
    void handleRequest(
      request,
      response,
      options.runtime.api,
      options.runtime.localIdentity,
    ).catch(() => {
      sendError(response, {
        status: 500,
        code: 'internal-error',
        message: 'An unexpected server error occurred.',
      });
    });
  });
  const bound = await listenForHttpRequests(
    server,
    host,
    options.port ?? DEFAULT_LOCAL_API_PORT,
  );
  return {
    server,
    ...bound,
    close: () => closeHttpServer(server),
  };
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
  } catch (error) {
    throw new LocalStagingStartupError(
      await buildVerificationStartupFailure(error, {
        detectLayout: () =>
          detectFamilyQuestSchemaLayout(
            runtime.sheetsTransport,
            runtime.verifier.identity.spreadsheetId,
          ),
      }),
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

export function formatVerificationStartupFailure(error: unknown): string {
  if (!(error instanceof FamilyQuestRuntimeConfigurationError)) {
    return 'Family Quest staging resources failed startup verification. Check staging credentials, schema compatibility and configured resource targets.';
  }
  switch (error.stage) {
    case 'schema-mirror':
      return 'Family Quest staging resources failed startup verification at the environment-local Drive schema.json mirror. Check the configured schema file/folder IDs, Drive read permission and exact canonical schema bytes.';
    case 'spreadsheet-metadata':
      return 'Family Quest staging resources failed startup verification at spreadsheet metadata. Check the configured staging spreadsheet ID and Sheets read permission/API enablement.';
    case 'spreadsheet-schema':
      return 'Family Quest staging resources failed startup verification: the staging spreadsheet is incompatible with the canonical schema version 3 contract (for example legacy 17-tab layout, missing/extra tabs, headers, Meta values or row validation). No migration or data changes were attempted; staging reconciliation requires separate owner authorization.';
    case 'enabled-assets':
      return 'Family Quest staging resources failed startup verification for enabled Drive assets. Check enabled asset metadata, folder membership, file size and SHA-256 digest.';
    case 'provider':
      return 'Family Quest staging resources failed startup verification while reading Google resources. Check staging credential validity/revocation, enabled Sheets/Drive APIs, network access and configured targets; offline checks cannot detect revoked keys or remote permission failures.';
    case 'configuration':
      return 'Family Quest staging resources failed startup verification because the runtime configuration is invalid. Check configured resource targets and environment.';
  }
}

function describeSchemaLayout(
  report: FamilyQuestSchemaDetectionReport,
): readonly string[] {
  const details: string[] = [];
  if (report.layout !== 'canonical-v3') {
    if (report.tabs.missing.length > 0) {
      details.push(
        `Missing canonical tabs: ${report.tabs.missing.join(', ')}.`,
      );
    }
    if (report.tabs.unexpected.length > 0) {
      details.push(`Unexpected tabs: ${report.tabs.unexpected.join(', ')}.`);
    }
  }
  if (report.meta.issues.length > 0) {
    details.push(`Meta issues: ${report.meta.issues.join(', ')}.`);
  }
  if (report.headerIssues.length > 0) {
    const sheets = [
      ...new Set(report.headerIssues.map((issue) => issue.sheet)),
    ].sort((left, right) => left.localeCompare(right));
    details.push(`Header issues on: ${sheets.join(', ')}.`);
  }
  if (details.length === 0 && report.layout === 'canonical-v3') {
    details.push(
      'Canonical v3 tabs and headers matched; failure is in Meta, row or relationship validation (values redacted).',
    );
  }
  return details;
}

export async function buildVerificationStartupFailure(
  error: unknown,
  options?: {
    readonly detectLayout?: () => Promise<FamilyQuestSchemaDetectionReport>;
  },
): Promise<string> {
  const base = formatVerificationStartupFailure(error);
  if (
    !(error instanceof FamilyQuestRuntimeConfigurationError) ||
    error.stage !== 'spreadsheet-schema' ||
    options?.detectLayout === undefined
  ) {
    return base;
  }
  try {
    const report = await options.detectLayout();
    const details = describeSchemaLayout(report);
    return [
      `${base} Detected spreadsheet layout: ${report.layout}.`,
      ...details,
    ].join(' ');
  } catch {
    return base;
  }
}

export function formatStartupFailure(error: unknown): string {
  if (
    error instanceof LocalStagingConfigurationError ||
    error instanceof LocalStagingStartupError
  ) {
    return error.message;
  }
  if (error instanceof FamilyQuestRuntimeConfigurationError) {
    return formatVerificationStartupFailure(error);
  }
  return formatLocalStagingStartupError(error);
}
