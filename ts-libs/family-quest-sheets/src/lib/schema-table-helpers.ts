import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  FAMILY_QUEST_LAYOUT_NAME,
  FAMILY_QUEST_SCHEMA_VERSION,
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_SHEET_NAMES,
} from './schema';
import type { SheetCellValue } from './transport';

export function rowFor(
  sheet: string,
  values: Readonly<Record<string, SheetCellValue | undefined>>,
): SheetCellValue[] {
  return (FAMILY_QUEST_SHEET_HEADERS[sheet] as readonly string[]).map(
    (header) => values[header] ?? '',
  );
}

export function createEmptyCanonicalTables(): Record<
  string,
  SheetCellValue[][]
> {
  const tables: Record<string, SheetCellValue[][]> = {};
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    tables[name] = [[...FAMILY_QUEST_SHEET_HEADERS[name]]];
  }
  return tables;
}

export function appendCanonicalMetaRows(
  tables: Record<string, SheetCellValue[][]>,
  initializedAt: string,
): void {
  tables['Meta']?.push(
    rowFor('Meta', {
      key: 'schemaVersion',
      value: String(FAMILY_QUEST_SCHEMA_VERSION),
    }),
    rowFor('Meta', { key: 'layoutName', value: FAMILY_QUEST_LAYOUT_NAME }),
    rowFor('Meta', {
      key: 'schemaDigest',
      value: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
    }),
    rowFor('Meta', { key: 'initializedAt', value: initializedAt }),
  );
}
