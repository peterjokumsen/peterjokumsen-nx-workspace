import {
  DomainValidationError,
  FamilyQuestError,
  createSystemClock,
  type AssetMetadata,
  type Clock,
  type IsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import type {
  DriveFileMetadata,
  FamilyQuestRuntimeEnvironment,
  GoogleDriveTransport,
} from './google-drive-transport';
import { decodeAssetRow, decodeTableRows } from './rows';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  FAMILY_QUEST_LAYOUT_NAME,
  FAMILY_QUEST_SCHEMA_VERSION,
  loadCanonicalFamilyQuestSchemaContract,
  sha256Hex,
  validateFamilyQuestSchema,
  type ValidatedFamilyQuestSchema,
} from './schema';
import type { GoogleSheetsTransport } from './transport';

const RUNTIME_CONFIGURATION_MESSAGE =
  'Family Quest runtime configuration is unavailable.';
const DEFAULT_CACHE_TTL_MS = 300_000;
export const MAX_SCHEMA_CACHE_TTL_MS = 300_000;
const MAX_ASSET_FOLDER_DEPTH = 32;

const SUPPORTED_IMAGE_TYPES: Readonly<Record<string, readonly string[]>> = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
};

export type FamilyQuestRuntimeFailureStage =
  | 'configuration'
  | 'schema-mirror'
  | 'spreadsheet-metadata'
  | 'spreadsheet-schema'
  | 'enabled-assets'
  | 'provider';

export class FamilyQuestRuntimeConfigurationError extends FamilyQuestError {
  readonly stage: FamilyQuestRuntimeFailureStage;

  constructor(stage: FamilyQuestRuntimeFailureStage = 'configuration') {
    super('internal-error', RUNTIME_CONFIGURATION_MESSAGE);
    this.name = 'FamilyQuestRuntimeConfigurationError';
    this.stage = stage;
  }
}

export interface FamilyQuestRuntimeIdentity {
  readonly environment: FamilyQuestRuntimeEnvironment;
  readonly spreadsheetId: string;
}

export interface FamilyQuestRuntimeConfig {
  readonly environment: FamilyQuestRuntimeEnvironment;
  readonly spreadsheetId: string;
  readonly schemaAssetFileId: string;
  readonly schemaAssetFolderId: string;
  readonly assetsFolderId?: string;
  readonly expectedSchemaDigest?: string;
  readonly schemaCacheTtlMs?: number;
}

export interface FamilyQuestRuntimeVerificationOptions {
  readonly config: FamilyQuestRuntimeConfig;
  readonly sheetsTransport: GoogleSheetsTransport;
  readonly driveTransport: GoogleDriveTransport;
  readonly clock?: Clock;
}

export interface VerifiedFamilyQuestRuntime {
  readonly environment: FamilyQuestRuntimeEnvironment;
  readonly spreadsheetId: string;
  readonly schemaVersion: 3;
  readonly layoutName: string;
  readonly schemaDigest: string;
  readonly verifiedAt: IsoDateTime;
}

export interface FamilyQuestRuntimeVerifier {
  readonly identity: FamilyQuestRuntimeIdentity;
  verify(): Promise<VerifiedFamilyQuestRuntime>;
  verifyAfterWrite(): Promise<VerifiedFamilyQuestRuntime>;
  invalidate(): void;
}

function assertNonEmptyIdentifier(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 300 ||
    /\s/.test(value)
  ) {
    throw new FamilyQuestRuntimeConfigurationError();
  }
}

function validateConfig(config: FamilyQuestRuntimeConfig): void {
  if (config.environment !== 'staging' && config.environment !== 'production') {
    throw new FamilyQuestRuntimeConfigurationError();
  }
  assertNonEmptyIdentifier(config.spreadsheetId);
  assertNonEmptyIdentifier(config.schemaAssetFileId);
  assertNonEmptyIdentifier(config.schemaAssetFolderId);
  if (config.assetsFolderId !== undefined) {
    assertNonEmptyIdentifier(config.assetsFolderId);
  }
  if (
    config.expectedSchemaDigest !== undefined &&
    config.expectedSchemaDigest !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST
  ) {
    throw new FamilyQuestRuntimeConfigurationError();
  }
  const ttl = config.schemaCacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > MAX_SCHEMA_CACHE_TTL_MS) {
    throw new FamilyQuestRuntimeConfigurationError();
  }
}

function assertTransportEnvironment(
  transport: unknown,
  expected: FamilyQuestRuntimeEnvironment,
): void {
  const environment = (transport as { readonly environment?: unknown })
    .environment;
  if (environment !== expected) {
    throw new FamilyQuestRuntimeConfigurationError();
  }
}

function assertSheetsTransportBinding(
  transport: unknown,
  config: FamilyQuestRuntimeConfig,
): void {
  assertTransportEnvironment(transport, config.environment);
  const spreadsheetId = (transport as { readonly spreadsheetId?: unknown })
    .spreadsheetId;
  if (spreadsheetId !== config.spreadsheetId) {
    throw new FamilyQuestRuntimeConfigurationError();
  }
}

async function readProviderResource<T>(
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new FamilyQuestRuntimeConfigurationError('provider');
  }
}

interface AssetFolderQueueEntry {
  readonly folderId: string;
  readonly depth: number;
}

async function loadUsableAssetFolder(
  driveTransport: GoogleDriveTransport,
  folderId: string,
  folderMetadataCache: Map<string, DriveFileMetadata>,
): Promise<DriveFileMetadata | null> {
  let metadata = folderMetadataCache.get(folderId);
  if (metadata === undefined) {
    metadata = await readProviderResource(() =>
      driveTransport.getFileMetadata(folderId),
    );
    folderMetadataCache.set(folderId, metadata);
  }
  if (
    metadata.id !== folderId ||
    metadata.mimeType !== 'application/vnd.google-apps.folder' ||
    metadata.trashed === true
  ) {
    return null;
  }
  return metadata;
}

function enqueueParentFolders(
  metadata: DriveFileMetadata,
  assetsFolderId: string,
  visited: Set<string>,
  queue: AssetFolderQueueEntry[],
  nextDepth: number,
): boolean {
  if ((metadata.parents ?? []).includes(assetsFolderId)) {
    return true;
  }
  for (const parentId of metadata.parents ?? []) {
    if (visited.has(parentId)) {
      continue;
    }
    visited.add(parentId);
    queue.push({ folderId: parentId, depth: nextDepth });
  }
  return false;
}

async function isInsideConfiguredAssetsFolder(
  driveTransport: GoogleDriveTransport,
  parentIds: readonly string[],
  assetsFolderId: string,
  folderMetadataCache: Map<string, DriveFileMetadata>,
): Promise<boolean> {
  if (parentIds.includes(assetsFolderId)) {
    return true;
  }
  const visited = new Set<string>(parentIds);
  const queue: AssetFolderQueueEntry[] = parentIds.map((folderId) => ({
    folderId,
    depth: 0,
  }));
  let current = queue.shift();
  while (current !== undefined) {
    const metadata = await loadUsableAssetFolder(
      driveTransport,
      current.folderId,
      folderMetadataCache,
    );
    if (
      metadata !== null &&
      current.depth < MAX_ASSET_FOLDER_DEPTH &&
      enqueueParentFolders(
        metadata,
        assetsFolderId,
        visited,
        queue,
        current.depth + 1,
      )
    ) {
      return true;
    }
    current = queue.shift();
  }
  return false;
}

async function verifyEnabledAssets(
  options: FamilyQuestRuntimeVerificationOptions,
  assets: readonly AssetMetadata[],
): Promise<void> {
  const enabledAssets = assets.filter((asset) => asset.enabled);
  if (enabledAssets.length === 0) {
    return;
  }
  const assetsFolderId = options.config.assetsFolderId;
  if (assetsFolderId === undefined) {
    throw new FamilyQuestRuntimeConfigurationError('enabled-assets');
  }
  const folderMetadataCache = new Map<string, DriveFileMetadata>();
  for (const asset of enabledAssets) {
    if (
      asset.driveFileId === undefined ||
      asset.driveFileId === options.config.schemaAssetFileId ||
      asset.fileName === undefined ||
      asset.altText === undefined ||
      asset.altText.trim() === ''
    ) {
      throw new FamilyQuestRuntimeConfigurationError('enabled-assets');
    }
    const metadata = await readProviderResource(() =>
      options.driveTransport.getFileMetadata(asset.driveFileId as string),
    );
    const fileName = asset.fileName;
    const supportedExtensions = SUPPORTED_IMAGE_TYPES[metadata.mimeType];
    if (
      metadata.id !== asset.driveFileId ||
      metadata.trashed === true ||
      metadata.name !== fileName ||
      !supportedExtensions?.some((extension) =>
        fileName.toLowerCase().endsWith(extension),
      )
    ) {
      throw new FamilyQuestRuntimeConfigurationError('enabled-assets');
    }
    if (
      !(await isInsideConfiguredAssetsFolder(
        options.driveTransport,
        metadata.parents ?? [],
        assetsFolderId,
        folderMetadataCache,
      ))
    ) {
      throw new FamilyQuestRuntimeConfigurationError('enabled-assets');
    }
    if (asset.checksumSha256 !== undefined) {
      const bytes = await readProviderResource(() =>
        options.driveTransport.getFileBytes(asset.driveFileId as string),
      );
      if (sha256Hex(bytes) !== asset.checksumSha256.toLowerCase()) {
        throw new FamilyQuestRuntimeConfigurationError('enabled-assets');
      }
    }
  }
}

async function performVerification(
  options: FamilyQuestRuntimeVerificationOptions,
  clock: Clock,
): Promise<VerifiedFamilyQuestRuntime> {
  try {
    validateConfig(options.config);
    assertSheetsTransportBinding(options.sheetsTransport, options.config);
    assertTransportEnvironment(
      options.driveTransport,
      options.config.environment,
    );
    const canonical = loadCanonicalFamilyQuestSchemaContract();
    if (canonical.digest !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST) {
      throw new FamilyQuestRuntimeConfigurationError('configuration');
    }
    const metadata = await readProviderResource(() =>
      options.driveTransport.getFileMetadata(options.config.schemaAssetFileId),
    );
    if (
      metadata.id !== options.config.schemaAssetFileId ||
      metadata.name !== 'schema.json' ||
      !(metadata.parents ?? []).includes(options.config.schemaAssetFolderId)
    ) {
      throw new FamilyQuestRuntimeConfigurationError('schema-mirror');
    }
    const content = await readProviderResource(() =>
      options.driveTransport.getFileContent(options.config.schemaAssetFileId),
    );
    if (
      content !== canonical.raw ||
      sha256Hex(content) !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST
    ) {
      throw new FamilyQuestRuntimeConfigurationError('schema-mirror');
    }
    const spreadsheetMetadata = await readProviderResource(() =>
      options.sheetsTransport.getSpreadsheet(options.config.spreadsheetId),
    );
    if (spreadsheetMetadata.spreadsheetId !== options.config.spreadsheetId) {
      throw new FamilyQuestRuntimeConfigurationError('spreadsheet-metadata');
    }
    let validated: ValidatedFamilyQuestSchema;
    try {
      validated = await validateFamilyQuestSchema(
        options.sheetsTransport,
        options.config.spreadsheetId,
        spreadsheetMetadata,
      );
    } catch (error) {
      if (error instanceof DomainValidationError) {
        throw new FamilyQuestRuntimeConfigurationError('spreadsheet-schema');
      }
      throw new FamilyQuestRuntimeConfigurationError('provider');
    }
    if (
      validated.schemaVersion !== FAMILY_QUEST_SCHEMA_VERSION ||
      validated.layoutName !== FAMILY_QUEST_LAYOUT_NAME ||
      validated.schemaDigest !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST
    ) {
      throw new FamilyQuestRuntimeConfigurationError('spreadsheet-schema');
    }
    const assets = decodeTableRows(
      'Assets',
      validated.tables['Assets'] ?? [],
      decodeAssetRow,
    );
    await verifyEnabledAssets(options, assets);
    return {
      environment: options.config.environment,
      spreadsheetId: options.config.spreadsheetId,
      schemaVersion: 3,
      layoutName: validated.layoutName,
      schemaDigest: validated.schemaDigest,
      verifiedAt: clock.now(),
    };
  } catch (error) {
    if (error instanceof FamilyQuestRuntimeConfigurationError) {
      throw error;
    }
    throw new FamilyQuestRuntimeConfigurationError('provider');
  }
}

export async function verifyFamilyQuestRuntime(
  options: FamilyQuestRuntimeVerificationOptions,
): Promise<VerifiedFamilyQuestRuntime> {
  return performVerification(options, options.clock ?? createSystemClock());
}

export function createFamilyQuestRuntimeVerifier(
  options: FamilyQuestRuntimeVerificationOptions,
): FamilyQuestRuntimeVerifier {
  const clock = options.clock ?? createSystemClock();
  let cached:
    | {
        readonly verified: VerifiedFamilyQuestRuntime;
        readonly expiresAtMs: number;
      }
    | undefined;
  let inFlight:
    | {
        readonly generation: number;
        readonly promise: Promise<VerifiedFamilyQuestRuntime>;
      }
    | undefined;
  let generation = 0;

  const invalidate = (): void => {
    generation += 1;
    cached = undefined;
    inFlight = undefined;
  };

  const verify = async (): Promise<VerifiedFamilyQuestRuntime> => {
    validateConfig(options.config);
    const ttl = options.config.schemaCacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    let nowMs: number;
    try {
      nowMs = Date.parse(clock.now());
    } catch {
      throw new FamilyQuestRuntimeConfigurationError();
    }
    if (!Number.isFinite(nowMs)) {
      throw new FamilyQuestRuntimeConfigurationError();
    }
    if (cached !== undefined && nowMs < cached.expiresAtMs) {
      return cached.verified;
    }
    const requestGeneration = generation;
    if (inFlight?.generation === requestGeneration) {
      return inFlight.promise;
    }
    const promise: Promise<VerifiedFamilyQuestRuntime> = performVerification(
      options,
      clock,
    )
      .then((verified) => {
        if (requestGeneration !== generation) {
          throw new FamilyQuestRuntimeConfigurationError();
        }
        const verifiedAtMs = Date.parse(verified.verifiedAt);
        if (!Number.isFinite(verifiedAtMs)) {
          throw new FamilyQuestRuntimeConfigurationError();
        }
        cached = {
          verified,
          expiresAtMs: verifiedAtMs + ttl,
        };
        return verified;
      })
      .catch((error: unknown) => {
        if (requestGeneration === generation) {
          cached = undefined;
        }
        if (error instanceof FamilyQuestRuntimeConfigurationError) {
          throw error;
        }
        throw new FamilyQuestRuntimeConfigurationError();
      })
      .finally(() => {
        if (inFlight?.promise === promise) {
          inFlight = undefined;
        }
      });
    inFlight = { generation: requestGeneration, promise };
    return promise;
  };

  return {
    identity: {
      environment: options.config.environment,
      spreadsheetId: options.config.spreadsheetId,
    },
    verify,
    async verifyAfterWrite() {
      invalidate();
      return verify();
    },
    invalidate,
  };
}
