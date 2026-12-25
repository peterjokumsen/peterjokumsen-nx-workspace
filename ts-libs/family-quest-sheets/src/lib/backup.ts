import {
  AuthorizationError,
  DomainValidationError,
  assertRecord,
  createDeterministicClock,
  type Clock,
  type IsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import { createHash } from 'node:crypto';
import {
  FAMILY_QUEST_SHEETS_SCHEMA_VERSION,
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_SHEET_NAMES,
  assertFamilyQuestSheetHeader,
  inspectFamilyQuestSchema,
  normalizeFamilyQuestSheetRows,
  readCurrentFamilyQuestSchema,
  writeFamilyQuestSheetTables,
  type FamilyQuestSheetName,
} from './schema';
import type { WriteSerializer } from './serializer';
import type { GoogleSheetsTransport } from './transport';

export interface FamilyQuestBackup {
  readonly schemaVersion: number;
  readonly exportedAt: IsoDateTime;
  readonly tables: Readonly<Record<FamilyQuestSheetName, string[][]>>;
  readonly checksumSha256: string;
}

export interface FamilyQuestBackupOptions {
  readonly transport: GoogleSheetsTransport;
  readonly spreadsheetId: string;
  readonly clock?: Clock;
  readonly serializer?: WriteSerializer;
}

function backupChecksum(
  tables: Readonly<Record<FamilyQuestSheetName, string[][]>>,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        FAMILY_QUEST_SHEET_NAMES.map((name) => [name, tables[name]]),
      ),
    )
    .digest('hex');
}

export async function exportFamilyQuestBackup(
  options: FamilyQuestBackupOptions,
): Promise<FamilyQuestBackup> {
  const tables = await readCurrentFamilyQuestSchema(
    options.transport,
    options.spreadsheetId,
  );
  const clock = options.clock ?? createDeterministicClock();
  return {
    schemaVersion: FAMILY_QUEST_SHEETS_SCHEMA_VERSION,
    exportedAt: clock.now(),
    tables,
    checksumSha256: backupChecksum(tables),
  };
}

function validateBackupTables(
  tables: unknown,
): Record<FamilyQuestSheetName, string[][]> {
  const record = assertRecord(tables, 'backup.tables');
  const result: Partial<Record<FamilyQuestSheetName, string[][]>> = {};
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    const raw = record[name];
    if (!Array.isArray(raw)) {
      throw new DomainValidationError(
        `Backup is missing a valid table for ${name}.`,
        { field: `backup.tables.${name}` },
      );
    }
    const rows = normalizeFamilyQuestSheetRows(
      name,
      raw as readonly (readonly string[])[],
    );
    if (rows.length === 0) {
      throw new DomainValidationError(
        `Backup table ${name} is missing headers.`,
        { field: `backup.tables.${name}.headers` },
      );
    }
    assertFamilyQuestSheetHeader(name, rows[0]);
    result[name] = rows;
  }
  return result as Record<FamilyQuestSheetName, string[][]>;
}

export interface RestoreFamilyQuestBackupResult {
  readonly schemaVersion: number;
  readonly restoredSheets: readonly FamilyQuestSheetName[];
}

export async function restoreFamilyQuestBackup(
  options: FamilyQuestBackupOptions,
  backup: FamilyQuestBackup,
): Promise<RestoreFamilyQuestBackupResult> {
  if (options.serializer === undefined) {
    throw new AuthorizationError(
      'Family Quest Sheets restore requires an explicit single-writer serializer.',
    );
  }
  return options.serializer.runExclusive(async () => {
    if (backup.schemaVersion !== FAMILY_QUEST_SHEETS_SCHEMA_VERSION) {
      throw new DomainValidationError(
        `Unsupported Family Quest backup schema version ${String(backup.schemaVersion)}.`,
        { field: 'backup.schemaVersion' },
      );
    }
    const tables = validateBackupTables(backup.tables);
    if (backupChecksum(tables) !== backup.checksumSha256) {
      throw new DomainValidationError(
        'Family Quest backup checksum does not match its tables.',
        { field: 'backup.checksumSha256' },
      );
    }
    const schema = await inspectFamilyQuestSchema(
      options.transport,
      options.spreadsheetId,
    );
    if (
      schema.schemaVersion !== FAMILY_QUEST_SHEETS_SCHEMA_VERSION ||
      schema.missingSheets.length > 0
    ) {
      throw new DomainValidationError(
        'Family Quest sheet schema must be initialized and current before restore.',
        { field: 'schema' },
      );
    }
    const paddedTables: Record<FamilyQuestSheetName, string[][]> = {
      ...tables,
    };
    for (const name of FAMILY_QUEST_SHEET_NAMES) {
      const currentRows = (schema.tables[name] as string[][]).length;
      const backupRows = tables[name].length;
      const targetRows = Math.max(currentRows, backupRows);
      const blankRow = new Array<string>(
        FAMILY_QUEST_SHEET_HEADERS[name].length,
      ).fill('');
      paddedTables[name] = [
        ...tables[name],
        ...new Array<string[]>(targetRows - backupRows).fill(blankRow),
      ];
    }
    await writeFamilyQuestSheetTables(
      {
        transport: options.transport,
        spreadsheetId: options.spreadsheetId,
      },
      paddedTables,
    );
    const restoredTables = await readCurrentFamilyQuestSchema(
      options.transport,
      options.spreadsheetId,
    );
    for (const name of FAMILY_QUEST_SHEET_NAMES) {
      if (
        JSON.stringify(restoredTables[name]) !== JSON.stringify(tables[name])
      ) {
        throw new DomainValidationError(
          `Family Quest backup restore readback validation failed for ${name}.`,
          { field: `backup.tables.${name}` },
        );
      }
    }
    return {
      schemaVersion: FAMILY_QUEST_SHEETS_SCHEMA_VERSION,
      restoredSheets: FAMILY_QUEST_SHEET_NAMES,
    };
  });
}
