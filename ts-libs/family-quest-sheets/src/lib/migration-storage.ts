import {
  DomainValidationError,
  parseIsoDateTime,
  type IsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import { createHash } from 'node:crypto';
import {
  chmod,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  unlink,
} from 'node:fs/promises';
import { join } from 'node:path';
import type { SheetCellValue } from './transport';

export type FamilyQuestMigrationEnvironment = 'staging' | 'production';

export type FamilyQuestMigrationSourceLayout =
  | 'legacy-live-17-tab'
  | 'repository-v1';

export interface FamilyQuestMigrationBackup {
  readonly backupId: string;
  readonly environment: FamilyQuestMigrationEnvironment;
  readonly spreadsheetId: string;
  readonly sourceLayout: FamilyQuestMigrationSourceLayout;
  readonly sourceSchemaVersion: number | null;
  readonly exportedAt: IsoDateTime;
  readonly tables: Readonly<
    Record<string, readonly (readonly SheetCellValue[])[]>
  >;
  readonly checksumSha256: string;
}

export type FamilyQuestMigrationPhase =
  | 'prepared'
  | 'tabs-added'
  | 'data-written'
  | 'meta-written'
  | 'completed'
  | 'rolling-back'
  | 'rollback-failed';

export interface FamilyQuestMigrationState {
  readonly migrationVersion: 1;
  readonly environment: FamilyQuestMigrationEnvironment;
  readonly spreadsheetId: string;
  readonly backupId: string;
  readonly sourceLayout: FamilyQuestMigrationSourceLayout;
  readonly sourceSchemaVersion: number | null;
  readonly initializedAt: IsoDateTime;
  readonly planChecksumSha256: string;
  readonly introducedTabs: readonly string[];
  readonly startedAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly phase: FamilyQuestMigrationPhase;
}

export interface FamilyQuestMigrationBackupStore {
  save(backupId: string, backup: FamilyQuestMigrationBackup): Promise<void>;
  load(backupId: string): Promise<FamilyQuestMigrationBackup | undefined>;
}

export interface FamilyQuestMigrationStateStore {
  load(
    environment: FamilyQuestMigrationEnvironment,
    spreadsheetId: string,
  ): Promise<FamilyQuestMigrationState | undefined>;
  save(state: FamilyQuestMigrationState): Promise<void>;
  clear(
    environment: FamilyQuestMigrationEnvironment,
    spreadsheetId: string,
  ): Promise<void>;
}

function assertNonEmpty(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 500) {
    throw new DomainValidationError(
      `${field} must be a non-empty identifier.`,
      {
        field,
      },
    );
  }
}

function assertEnvironment(
  value: unknown,
): asserts value is FamilyQuestMigrationEnvironment {
  if (value !== 'staging' && value !== 'production') {
    throw new DomainValidationError(
      'Migration environment must be staging or production.',
      { field: 'migration.environment' },
    );
  }
}

function assertPrivateMode(mode: number, field: string): void {
  if ((mode & 0o077) !== 0) {
    throw new DomainValidationError(
      'Migration storage must be private to the owner.',
      { field },
    );
  }
}

async function ensurePrivateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await stat(directory);
  if (!info.isDirectory()) {
    throw new DomainValidationError(
      'Migration storage path must be a directory.',
      {
        field: 'migration.storage',
      },
    );
  }
  if ((info.mode & 0o077) !== 0) {
    await chmod(directory, 0o700);
  }
}

async function writePrivateJson(
  directory: string,
  fileName: string,
  value: unknown,
): Promise<void> {
  await ensurePrivateDirectory(directory);
  const target = join(directory, fileName);
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value)}\n`, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await chmod(temporary, 0o600);
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function readPrivateJson(
  directory: string,
  fileName: string,
): Promise<unknown | undefined> {
  const target = join(directory, fileName);
  let raw: string;
  try {
    raw = await readFile(target, 'utf8');
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return undefined;
    }
    throw error;
  }
  const info = await stat(target);
  assertPrivateMode(info.mode, 'migration.storage');
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new DomainValidationError(
      'Migration storage contains invalid JSON.',
      {
        field: 'migration.storage',
      },
    );
  }
}

function storageKey(parts: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function validateBackupShape(value: unknown): FamilyQuestMigrationBackup {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DomainValidationError('Migration backup is malformed.', {
      field: 'backup',
    });
  }
  const record = value as Record<string, unknown>;
  assertNonEmpty(record['backupId'], 'backup.backupId');
  assertEnvironment(record['environment']);
  assertNonEmpty(record['spreadsheetId'], 'backup.spreadsheetId');
  if (
    record['sourceLayout'] !== 'legacy-live-17-tab' &&
    record['sourceLayout'] !== 'repository-v1'
  ) {
    throw new DomainValidationError('Migration backup layout is unsupported.', {
      field: 'backup.sourceLayout',
    });
  }
  if (
    record['sourceSchemaVersion'] !== null &&
    record['sourceSchemaVersion'] !== 1
  ) {
    throw new DomainValidationError(
      'Migration backup schema version is unsupported.',
      { field: 'backup.sourceSchemaVersion' },
    );
  }
  parseIsoDateTime(record['exportedAt'], 'backup.exportedAt');
  if (
    typeof record['tables'] !== 'object' ||
    record['tables'] === null ||
    Array.isArray(record['tables'])
  ) {
    throw new DomainValidationError('Migration backup tables are malformed.', {
      field: 'backup.tables',
    });
  }
  if (
    typeof record['checksumSha256'] !== 'string' ||
    !/^[a-f0-9]{64}$/.test(record['checksumSha256'])
  ) {
    throw new DomainValidationError('Migration backup checksum is malformed.', {
      field: 'backup.checksumSha256',
    });
  }
  return value as FamilyQuestMigrationBackup;
}

function validateStateShape(value: unknown): FamilyQuestMigrationState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DomainValidationError('Migration state is malformed.', {
      field: 'migration.state',
    });
  }
  const record = value as Record<string, unknown>;
  if (record['migrationVersion'] !== 1) {
    throw new DomainValidationError('Migration state version is unsupported.', {
      field: 'migration.state.migrationVersion',
    });
  }
  assertEnvironment(record['environment']);
  assertNonEmpty(record['spreadsheetId'], 'migration.state.spreadsheetId');
  assertNonEmpty(record['backupId'], 'migration.state.backupId');
  if (
    record['sourceLayout'] !== 'legacy-live-17-tab' &&
    record['sourceLayout'] !== 'repository-v1'
  ) {
    throw new DomainValidationError('Migration state layout is unsupported.', {
      field: 'migration.state.sourceLayout',
    });
  }
  if (
    record['sourceSchemaVersion'] !== null &&
    record['sourceSchemaVersion'] !== 1
  ) {
    throw new DomainValidationError(
      'Migration state schema version is unsupported.',
      { field: 'migration.state.sourceSchemaVersion' },
    );
  }
  parseIsoDateTime(record['initializedAt'], 'migration.state.initializedAt');
  if (
    typeof record['planChecksumSha256'] !== 'string' ||
    !/^[a-f0-9]{64}$/.test(record['planChecksumSha256'])
  ) {
    throw new DomainValidationError(
      'Migration state plan checksum is malformed.',
      { field: 'migration.state.planChecksumSha256' },
    );
  }
  if (
    !Array.isArray(record['introducedTabs']) ||
    record['introducedTabs'].some((title) => typeof title !== 'string')
  ) {
    throw new DomainValidationError(
      'Migration state introduced tabs are malformed.',
      { field: 'migration.state.introducedTabs' },
    );
  }
  parseIsoDateTime(record['startedAt'], 'migration.state.startedAt');
  parseIsoDateTime(record['updatedAt'], 'migration.state.updatedAt');
  const phase = record['phase'];
  if (
    phase !== 'prepared' &&
    phase !== 'tabs-added' &&
    phase !== 'data-written' &&
    phase !== 'meta-written' &&
    phase !== 'completed' &&
    phase !== 'rolling-back' &&
    phase !== 'rollback-failed'
  ) {
    throw new DomainValidationError('Migration state phase is unsupported.', {
      field: 'migration.state.phase',
    });
  }
  return value as FamilyQuestMigrationState;
}

export class FileFamilyQuestMigrationBackupStore
  implements FamilyQuestMigrationBackupStore
{
  constructor(private readonly directory: string) {}

  async save(
    backupId: string,
    backup: FamilyQuestMigrationBackup,
  ): Promise<void> {
    assertNonEmpty(backupId, 'backup.backupId');
    const validated = validateBackupShape(backup);
    if (validated.backupId !== backupId) {
      throw new DomainValidationError(
        'Migration backup identifier does not match its payload.',
        { field: 'backup.backupId' },
      );
    }
    await writePrivateJson(
      this.directory,
      `backup-${storageKey([backupId])}.json`,
      validated,
    );
  }

  async load(
    backupId: string,
  ): Promise<FamilyQuestMigrationBackup | undefined> {
    assertNonEmpty(backupId, 'backup.backupId');
    const loaded = await readPrivateJson(
      this.directory,
      `backup-${storageKey([backupId])}.json`,
    );
    if (loaded === undefined) {
      return undefined;
    }
    const backup = validateBackupShape(loaded);
    if (backup.backupId !== backupId) {
      throw new DomainValidationError(
        'Migration backup identifier does not match its payload.',
        { field: 'backup.backupId' },
      );
    }
    return backup;
  }
}

export class FileFamilyQuestMigrationStateStore
  implements FamilyQuestMigrationStateStore
{
  constructor(private readonly directory: string) {}

  private fileName(
    environment: FamilyQuestMigrationEnvironment,
    spreadsheetId: string,
  ): string {
    return `state-${storageKey([environment, spreadsheetId])}.json`;
  }

  async load(
    environment: FamilyQuestMigrationEnvironment,
    spreadsheetId: string,
  ): Promise<FamilyQuestMigrationState | undefined> {
    assertEnvironment(environment);
    assertNonEmpty(spreadsheetId, 'migration.state.spreadsheetId');
    const loaded = await readPrivateJson(
      this.directory,
      this.fileName(environment, spreadsheetId),
    );
    if (loaded === undefined) {
      return undefined;
    }
    const state = validateStateShape(loaded);
    if (
      state.environment !== environment ||
      state.spreadsheetId !== spreadsheetId
    ) {
      throw new DomainValidationError(
        'Migration state identity does not match the requested spreadsheet.',
        { field: 'migration.state.spreadsheetId' },
      );
    }
    return state;
  }

  async save(state: FamilyQuestMigrationState): Promise<void> {
    const validated = validateStateShape(state);
    await writePrivateJson(
      this.directory,
      this.fileName(validated.environment, validated.spreadsheetId),
      validated,
    );
  }

  async clear(
    environment: FamilyQuestMigrationEnvironment,
    spreadsheetId: string,
  ): Promise<void> {
    assertEnvironment(environment);
    assertNonEmpty(spreadsheetId, 'migration.state.spreadsheetId');
    try {
      await unlink(
        this.directory + '/' + this.fileName(environment, spreadsheetId),
      );
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        return;
      }
      throw error;
    }
  }
}
