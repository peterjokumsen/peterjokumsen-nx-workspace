import {
  DomainValidationError,
  parseIsoDate,
  parseIsoDateTime,
  parseRecordedTimestamp,
} from '@peterjokumsen/family-quest/domain';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { GoogleSheetsTransport, SheetCellValue } from './transport';

export const FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST =
  '43ad6d61d07cd7c501c337f4eb7ddc734612dd34085be35cd028e681afb05925';

export const FAMILY_QUEST_SCHEMA_VERSION = 3;
export const FAMILY_QUEST_LAYOUT_NAME = 'family-quest';

export type FamilyQuestColumnType =
  | 'string'
  | 'integer'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'json';

export interface FamilyQuestSchemaColumn {
  readonly name: string;
  readonly type: FamilyQuestColumnType;
  readonly requiredOnNewRow?: boolean;
  readonly pattern?: string;
  readonly maxLength?: number;
  readonly enum?: readonly string[];
  readonly minimum?: number;
  readonly jsonType?: string;
  readonly format?: string;
  readonly historicalDateOnly?: boolean;
  readonly acceptIntegerCell?: boolean;
  readonly blankMeansNull?: boolean;
  readonly references?: string;
  readonly referenceMode?: string;
  readonly legacy?: boolean;
  readonly addedInVersion?: number;
}

export interface FamilyQuestSchemaSheet {
  readonly primaryKey: string;
  readonly ownership?: string;
  readonly columns: readonly FamilyQuestSchemaColumn[];
  readonly invariants?: readonly string[];
}

export interface FamilyQuestSchemaContract {
  readonly contractFormatVersion: number;
  readonly schemaVersion: number;
  readonly contractName: string;
  readonly layoutName: string;
  readonly status: string;
  readonly description?: string;
  readonly authority?: Readonly<Record<string, string>>;
  readonly headerRow?: number;
  readonly sheets: Readonly<Record<string, FamilyQuestSchemaSheet>>;
  readonly requestContract?: Readonly<Record<string, unknown>>;
  readonly reconciliation?: Readonly<Record<string, unknown>>;
}

export interface LoadedFamilyQuestSchemaContract {
  readonly raw: string;
  readonly digest: string;
  readonly contract: FamilyQuestSchemaContract;
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

let cachedContract: LoadedFamilyQuestSchemaContract | undefined;

/**
 * Loads the bundled canonical schema.json bytes and verifies their reviewed
 * SHA-256 digest before returning parsed contract metadata.
 */
export function loadCanonicalFamilyQuestSchemaContract(): LoadedFamilyQuestSchemaContract {
  if (cachedContract !== undefined) {
    return cachedContract;
  }
  const raw = readFileSync(
    resolve(__dirname, '..', '..', 'schema.json'),
    'utf8',
  );
  const digest = sha256Hex(raw);
  if (digest !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST) {
    throw new Error('Bundled canonical schema contract digest mismatch.');
  }
  const contract = JSON.parse(raw) as FamilyQuestSchemaContract;
  if (
    contract.schemaVersion !== FAMILY_QUEST_SCHEMA_VERSION ||
    contract.layoutName !== FAMILY_QUEST_LAYOUT_NAME
  ) {
    throw new Error('Bundled canonical schema contract metadata is invalid.');
  }
  cachedContract = { raw, digest, contract };
  return cachedContract;
}

function loadContract(): FamilyQuestSchemaContract {
  return loadCanonicalFamilyQuestSchemaContract().contract;
}

export const FAMILY_QUEST_SHEET_NAMES = Object.keys(
  loadContract().sheets,
) as readonly string[];

export const FAMILY_QUEST_SHEET_HEADERS: Readonly<
  Record<string, readonly string[]>
> = Object.fromEntries(
  Object.entries(loadContract().sheets).map(([name, sheet]) => [
    name,
    sheet.columns.map((column) => column.name),
  ]),
);

export const FAMILY_QUEST_PRIMARY_KEYS: Readonly<Record<string, string>> =
  Object.fromEntries(
    Object.entries(loadContract().sheets).map(([name, sheet]) => [
      name,
      sheet.primaryKey,
    ]),
  );

export interface FamilyQuestHeaderIssue {
  readonly sheet: string;
  readonly kind:
    | 'missing-header'
    | 'duplicate-column'
    | 'missing-column'
    | 'unexpected-column'
    | 'reordered-columns';
  readonly missingColumns?: readonly string[];
  readonly unexpectedColumns?: readonly string[];
  readonly duplicateColumns?: readonly string[];
}

function trimTrailingEmpty(
  values: readonly SheetCellValue[],
): SheetCellValue[] {
  const result = [...values];
  while (result.length > 0 && result[result.length - 1] === '') {
    result.pop();
  }
  return result;
}

export function inspectFamilyQuestHeader(
  sheet: string,
  expected: readonly string[],
  headerRow: readonly SheetCellValue[] | undefined,
): FamilyQuestHeaderIssue | null {
  if (headerRow === undefined) {
    return { sheet, kind: 'missing-header' };
  }
  const trimmedHeader = trimTrailingEmpty(headerRow);
  const nonString = trimmedHeader.filter((cell) => typeof cell !== 'string');
  if (nonString.length > 0) {
    return {
      sheet,
      kind: 'unexpected-column',
      unexpectedColumns: nonString.map((cell) => `<non-string ${typeof cell}>`),
    };
  }
  const actual = trimmedHeader as string[];
  const populated = actual.filter((column) => column !== '');
  const counts = new Map<string, number>();
  for (const column of populated) {
    counts.set(column, (counts.get(column) ?? 0) + 1);
  }
  const duplicateColumns = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([column]) => column);
  if (duplicateColumns.length > 0) {
    return { sheet, kind: 'duplicate-column', duplicateColumns };
  }
  const missingColumns = expected.filter(
    (column) => !populated.includes(column),
  );
  const unexpectedColumns = populated.filter(
    (column) => !expected.includes(column),
  );
  if (missingColumns.length > 0) {
    return {
      sheet,
      kind: 'missing-column',
      missingColumns,
      ...(unexpectedColumns.length > 0 ? { unexpectedColumns } : {}),
    };
  }
  if (unexpectedColumns.length > 0) {
    return { sheet, kind: 'unexpected-column', unexpectedColumns };
  }
  if (
    actual.length !== expected.length ||
    actual.some((column, index) => column !== expected[index])
  ) {
    return { sheet, kind: 'reordered-columns' };
  }
  return null;
}

export function assertFamilyQuestSheetHeader(
  sheet: string,
  headerRow: readonly SheetCellValue[] | undefined,
): readonly string[] {
  const expected = FAMILY_QUEST_SHEET_HEADERS[sheet];
  if (expected === undefined) {
    throw new DomainValidationError(`Unknown Family Quest sheet ${sheet}.`, {
      field: `${sheet}.unknown`,
    });
  }
  const issue = inspectFamilyQuestHeader(sheet, expected, headerRow);
  if (issue !== null) {
    throw new DomainValidationError(
      `Family Quest sheet ${sheet} has ${issue.kind.replace('-', ' ')}.`,
      { field: `${sheet}.headers` },
    );
  }
  return expected;
}

function assertStringCell(
  field: string,
  column: FamilyQuestSchemaColumn,
  value: SheetCellValue,
): void {
  if (column.acceptIntegerCell === true && typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new DomainValidationError(
        `${field} must be a non-negative integer or numeric label text.`,
        { field },
      );
    }
    return;
  }
  if (typeof value !== 'string') {
    throw new DomainValidationError(`${field} must be text.`, { field });
  }
  if (column.maxLength !== undefined && value.length > column.maxLength) {
    throw new DomainValidationError(`${field} is too long.`, { field });
  }
  if (column.enum !== undefined && !column.enum.includes(value)) {
    throw new DomainValidationError(`${field} is not an allowed value.`, {
      field,
    });
  }
  if (column.pattern !== undefined && !new RegExp(column.pattern).test(value)) {
    throw new DomainValidationError(`${field} has an invalid format.`, {
      field,
    });
  }
}

function parseIntegerCell(value: SheetCellValue): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value)) {
    return Number(value);
  }
  return Number.NaN;
}

function assertIntegerCell(
  field: string,
  column: FamilyQuestSchemaColumn,
  value: SheetCellValue,
): void {
  const parsed = parseIntegerCell(value);
  if (
    !Number.isSafeInteger(parsed) ||
    (column.minimum !== undefined && parsed < column.minimum)
  ) {
    throw new DomainValidationError(`${field} must be an integer.`, { field });
  }
}

function assertJsonCell(
  field: string,
  column: FamilyQuestSchemaColumn,
  value: SheetCellValue,
): void {
  if (typeof value !== 'string') {
    throw new DomainValidationError(`${field} must contain JSON text.`, {
      field,
    });
  }
  if (value.length > 100000) {
    throw new DomainValidationError(`${field} is too large.`, { field });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    throw new DomainValidationError(`${field} must contain valid JSON.`, {
      field,
    });
  }
  const isRecord =
    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  switch (column.jsonType) {
    case 'object':
      if (!isRecord) {
        throw new DomainValidationError(`${field} must be a JSON object.`, {
          field,
        });
      }
      return;
    case 'object-or-null':
      if (parsed !== null && !isRecord) {
        throw new DomainValidationError(
          `${field} must be a JSON object or null.`,
          { field },
        );
      }
      return;
    case 'array':
      if (!Array.isArray(parsed)) {
        throw new DomainValidationError(`${field} must be a JSON array.`, {
          field,
        });
      }
      return;
    case 'array-or-null':
      if (parsed !== null && !Array.isArray(parsed)) {
        throw new DomainValidationError(
          `${field} must be a JSON array or null.`,
          { field },
        );
      }
      return;
  }
}

function assertCellType(
  sheet: string,
  column: FamilyQuestSchemaColumn,
  value: SheetCellValue,
): void {
  const field = `${sheet}.${column.name}`;
  if (typeof value === 'string' && value === '') {
    return;
  }
  switch (column.type) {
    case 'string':
      assertStringCell(field, column, value);
      return;
    case 'integer':
      assertIntegerCell(field, column, value);
      return;
    case 'boolean':
      if (typeof value !== 'boolean' && value !== 'true' && value !== 'false') {
        throw new DomainValidationError(`${field} must be a boolean.`, {
          field,
        });
      }
      return;
    case 'date':
      parseIsoDate(value, field);
      return;
    case 'datetime':
      if (column.historicalDateOnly === true) {
        parseRecordedTimestamp(value, field);
      } else {
        parseIsoDateTime(value, field);
      }
      return;
    case 'json':
      assertJsonCell(field, column, value);
      return;
  }
}

export function normalizeFamilyQuestTableRows(
  sheet: string,
  rows: readonly (readonly SheetCellValue[])[],
): SheetCellValue[][] {
  if (rows.length === 0) {
    throw new DomainValidationError(
      `Family Quest sheet ${sheet} is missing headers.`,
      { field: `${sheet}.headers` },
    );
  }
  const headers = assertFamilyQuestSheetHeader(sheet, rows[0]);
  const width = headers.length;
  const normalized: SheetCellValue[][] = [];
  rows.slice(1).forEach((rawRow, index) => {
    if (rawRow.slice(width).some((cell) => cell !== '')) {
      throw new DomainValidationError(
        `Family Quest sheet ${sheet} row ${index + 2} has extra populated columns.`,
        { field: `${sheet}.row` },
      );
    }
    if (rawRow.every((cell) => cell === '')) {
      return;
    }
    normalized.push([
      ...rawRow.slice(0, width),
      ...new Array<SheetCellValue>(Math.max(0, width - rawRow.length)).fill(''),
    ]);
  });
  return normalized;
}

export function validateFamilyQuestTable(
  sheet: string,
  rows: readonly (readonly SheetCellValue[])[],
): SheetCellValue[][] {
  const normalized = normalizeFamilyQuestTableRows(sheet, rows);
  const schemaSheet = loadContract().sheets[sheet];
  if (schemaSheet === undefined) {
    throw new DomainValidationError(`Unknown Family Quest sheet ${sheet}.`, {
      field: `${sheet}.unknown`,
    });
  }
  const primaryIndex = schemaSheet.columns.findIndex(
    (column) => column.name === schemaSheet.primaryKey,
  );
  const seen = new Set<string>();
  for (let rowIndex = 0; rowIndex < normalized.length; rowIndex += 1) {
    const row = normalized[rowIndex] as SheetCellValue[];
    schemaSheet.columns.forEach((column, columnIndex) => {
      assertCellType(sheet, column, row[columnIndex] as SheetCellValue);
    });
    const key = row[primaryIndex] as SheetCellValue;
    if (typeof key !== 'string' || key === '') {
      throw new DomainValidationError(
        `Family Quest sheet ${sheet} row ${rowIndex + 2} is missing primary key ${schemaSheet.primaryKey}.`,
        { field: `${sheet}.${schemaSheet.primaryKey}` },
      );
    }
    if (seen.has(key)) {
      throw new DomainValidationError(
        `Family Quest sheet ${sheet} has duplicate primary key ${schemaSheet.primaryKey}.`,
        { field: `${sheet}.${schemaSheet.primaryKey}` },
      );
    }
    seen.add(key);
  }
  return normalized;
}

function validateMetaRows(rows: readonly (readonly SheetCellValue[])[]): void {
  const normalized = validateFamilyQuestTable('Meta', rows);
  const values = new Map<string, string>();
  for (const row of normalized) {
    const key = row[0] as string;
    const value = row[1] as string;
    if (values.has(key)) {
      throw new DomainValidationError('Meta contains a duplicate key.', {
        field: 'Meta.key',
      });
    }
    values.set(key, value);
  }
  const requiredKeys = new Set([
    'schemaVersion',
    'layoutName',
    'schemaDigest',
    'initializedAt',
  ]);
  for (const key of requiredKeys) {
    if (!values.has(key)) {
      throw new DomainValidationError(`Meta is missing required key ${key}.`, {
        field: `Meta.${key}`,
      });
    }
  }
  for (const key of values.keys()) {
    if (!requiredKeys.has(key)) {
      throw new DomainValidationError(`Meta contains unexpected key ${key}.`, {
        field: 'Meta.key',
      });
    }
  }
  if (values.get('schemaVersion') !== String(FAMILY_QUEST_SCHEMA_VERSION)) {
    throw new DomainValidationError(
      `Meta schemaVersion must be ${FAMILY_QUEST_SCHEMA_VERSION}.`,
      { field: 'Meta.schemaVersion' },
    );
  }
  if (values.get('layoutName') !== FAMILY_QUEST_LAYOUT_NAME) {
    throw new DomainValidationError(
      `Meta layoutName must be ${FAMILY_QUEST_LAYOUT_NAME}.`,
      { field: 'Meta.layoutName' },
    );
  }
  if (values.get('schemaDigest') !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST) {
    throw new DomainValidationError(
      'Meta schemaDigest must match the bundled canonical schema.',
      { field: 'Meta.schemaDigest' },
    );
  }
  parseIsoDateTime(values.get('initializedAt'), 'Meta.initializedAt');
}

export interface ValidatedFamilyQuestSchema {
  readonly schemaVersion: 3;
  readonly layoutName: string;
  readonly schemaDigest: string;
  readonly tables: Readonly<Record<string, SheetCellValue[][]>>;
}

export function validateFamilyQuestSchemaTables(
  tables: Readonly<Record<string, readonly (readonly SheetCellValue[])[]>>,
): ValidatedFamilyQuestSchema {
  for (const name of Object.keys(tables)) {
    if (!FAMILY_QUEST_SHEET_NAMES.includes(name)) {
      throw new DomainValidationError(
        `Family Quest schema contains unexpected sheet ${name}.`,
        { field: `${name}.unexpected` },
      );
    }
  }
  const normalized: Record<string, SheetCellValue[][]> = {};
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    const rows = tables[name];
    if (rows === undefined) {
      throw new DomainValidationError(
        `Family Quest schema is missing sheet ${name}.`,
        { field: `${name}.missing` },
      );
    }
    normalized[name] = [
      [...FAMILY_QUEST_SHEET_HEADERS[name]],
      ...validateFamilyQuestTable(name, rows),
    ];
  }
  validateMetaRows(tables['Meta'] as readonly (readonly SheetCellValue[])[]);
  return {
    schemaVersion: 3,
    layoutName: FAMILY_QUEST_LAYOUT_NAME,
    schemaDigest: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
    tables: normalized,
  };
}

export async function validateFamilyQuestSchema(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
  providedMetadata?: Awaited<
    ReturnType<GoogleSheetsTransport['getSpreadsheet']>
  >,
): Promise<ValidatedFamilyQuestSchema> {
  const metadata =
    providedMetadata ?? (await transport.getSpreadsheet(spreadsheetId));
  const titles = metadata.sheets.map((sheet) => sheet.properties.title);
  const titleSet = new Set(titles);
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    if (!titleSet.has(name)) {
      throw new DomainValidationError(
        `Family Quest schema is missing sheet ${name}.`,
        { field: `${name}.missing` },
      );
    }
  }
  for (const title of titles) {
    if (!FAMILY_QUEST_SHEET_NAMES.includes(title)) {
      throw new DomainValidationError(
        `Family Quest schema contains unexpected sheet ${title}.`,
        { field: `${title}.unexpected` },
      );
    }
  }
  const valueRanges = await transport.batchGetValues(
    spreadsheetId,
    FAMILY_QUEST_SHEET_NAMES.map((name) => name),
  );
  const tables: Record<string, readonly (readonly SheetCellValue[])[]> = {};
  valueRanges.forEach((range, index) => {
    const name = FAMILY_QUEST_SHEET_NAMES[index] ?? range.range.split('!')[0];
    if (name !== undefined) {
      tables[name] = range.values ?? [];
    }
  });
  return validateFamilyQuestSchemaTables(tables);
}

export async function readCanonicalFamilyQuestTableRows(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
  sheet: string,
): Promise<SheetCellValue[][]> {
  const valueRanges = await transport.batchGetValues(spreadsheetId, [sheet]);
  const rows = valueRanges[0]?.values ?? [];
  return validateFamilyQuestTable(sheet, rows);
}

export type FamilyQuestSchemaDetectionLayout =
  | 'empty'
  | 'canonical-v3'
  | 'incompatible';

export interface FamilyQuestSchemaDetectionReport {
  readonly layout: FamilyQuestSchemaDetectionLayout;
  readonly schemaVersion: number | null;
  readonly layoutName: string | null;
  readonly tabs: {
    readonly observed: readonly string[];
    readonly missing: readonly string[];
    readonly unexpected: readonly string[];
  };
  readonly headerIssues: readonly FamilyQuestHeaderIssue[];
  readonly meta: {
    readonly schemaVersion: number | null;
    readonly layoutName: string | null;
    readonly schemaDigest: string | null;
    readonly initializedAt: string | null;
    readonly issues: readonly string[];
  };
}

function emptyDetectionReport(): FamilyQuestSchemaDetectionReport {
  return {
    layout: 'empty',
    schemaVersion: null,
    layoutName: null,
    tabs: { observed: [], missing: [], unexpected: [] },
    headerIssues: [],
    meta: {
      schemaVersion: null,
      layoutName: null,
      schemaDigest: null,
      initializedAt: null,
      issues: [],
    },
  };
}

async function readDetectionInputs(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
  observed: readonly string[],
): Promise<{
  readonly headers: Record<string, readonly SheetCellValue[] | undefined>;
  readonly metaRows: readonly (readonly SheetCellValue[])[] | undefined;
}> {
  const headerRanges = await transport.batchGetValues(
    spreadsheetId,
    observed.map((name) => `${name}!1:1`),
  );
  const headers: Record<string, readonly SheetCellValue[] | undefined> = {};
  headerRanges.forEach((range, index) => {
    const name = observed[index] ?? range.range.split('!')[0] ?? '';
    headers[name] = range.values?.[0];
  });
  const metaRows = observed.includes('Meta')
    ? ((await transport.batchGetValues(spreadsheetId, ['Meta']))[0]?.values ??
      [])
    : undefined;
  return { headers, metaRows };
}

function collectMetaRows(
  metaRows: readonly (readonly SheetCellValue[])[],
  issues: string[],
): Map<string, string> {
  const values = new Map<string, string>();
  for (const row of metaRows.slice(1)) {
    if (row.every((cell) => cell === '')) {
      continue;
    }
    const rawKey = row[0] ?? '';
    const rawValue = row[1] ?? '';
    if (typeof rawKey !== 'string' || rawKey === '') {
      issues.push('invalid-row');
      continue;
    }
    if (typeof rawValue !== 'string') {
      issues.push('invalid-value');
      continue;
    }
    if (values.has(rawKey)) {
      issues.push(`duplicate-key:${rawKey}`);
    } else {
      values.set(rawKey, rawValue);
    }
  }
  return values;
}

function parseMetaSchemaVersion(
  rawVersion: string | undefined,
  issues: string[],
): number | null {
  if (rawVersion === undefined) {
    issues.push('missing-schemaVersion');
    return null;
  }
  if (/^\d+$/.test(rawVersion)) {
    return Number.parseInt(rawVersion, 10);
  }
  issues.push('invalid-schemaVersion');
  return null;
}

function inspectMetaDetection(
  metaRows: readonly (readonly SheetCellValue[])[] | undefined,
): FamilyQuestSchemaDetectionReport['meta'] {
  if (metaRows === undefined) {
    return {
      schemaVersion: null,
      layoutName: null,
      schemaDigest: null,
      initializedAt: null,
      issues: ['missing'],
    };
  }
  const issues: string[] = [];
  const values = collectMetaRows(metaRows, issues);
  const schemaVersion = parseMetaSchemaVersion(
    values.get('schemaVersion'),
    issues,
  );
  const layoutName = values.get('layoutName') ?? null;
  const schemaDigest = values.get('schemaDigest') ?? null;
  const initializedAt = values.get('initializedAt') ?? null;
  if (layoutName === null) {
    issues.push('missing-layoutName');
  } else if (layoutName !== FAMILY_QUEST_LAYOUT_NAME) {
    issues.push('layout-name-mismatch');
  }
  if (schemaDigest === null) {
    issues.push('missing-schemaDigest');
  } else if (schemaDigest !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST) {
    issues.push('digest-mismatch');
  }
  if (schemaVersion !== null && schemaVersion !== FAMILY_QUEST_SCHEMA_VERSION) {
    issues.push('schema-version-mismatch');
  }
  if (initializedAt === null) {
    issues.push('missing-initializedAt');
  } else {
    try {
      parseIsoDateTime(initializedAt, 'Meta.initializedAt');
    } catch {
      issues.push('invalid-initializedAt');
    }
  }
  return {
    schemaVersion,
    layoutName,
    schemaDigest,
    initializedAt,
    issues,
  };
}

function layoutForDetection(
  missing: readonly string[],
  unexpected: readonly string[],
  headerIssues: readonly FamilyQuestHeaderIssue[],
  metaIssues: readonly string[],
): FamilyQuestSchemaDetectionLayout {
  if (
    missing.length === 0 &&
    unexpected.length === 0 &&
    headerIssues.length === 0 &&
    metaIssues.length === 0
  ) {
    return 'canonical-v3';
  }
  return 'incompatible';
}

export async function detectFamilyQuestSchemaLayout(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
): Promise<FamilyQuestSchemaDetectionReport> {
  const metadata = await transport.getSpreadsheet(spreadsheetId);
  const observed = metadata.sheets.map((sheet) => sheet.properties.title);
  if (observed.length === 0) {
    return emptyDetectionReport();
  }
  const { headers, metaRows } = await readDetectionInputs(
    transport,
    spreadsheetId,
    observed,
  );
  const observedSet = new Set(observed);
  const missing = FAMILY_QUEST_SHEET_NAMES.filter(
    (name) => !observedSet.has(name),
  );
  const unexpected = observed.filter(
    (name) => !FAMILY_QUEST_SHEET_NAMES.includes(name),
  );
  const headerIssues = FAMILY_QUEST_SHEET_NAMES.map((name) =>
    inspectFamilyQuestHeader(
      name,
      FAMILY_QUEST_SHEET_HEADERS[name] as readonly string[],
      headers[name],
    ),
  ).filter((issue): issue is FamilyQuestHeaderIssue => issue !== null);
  const meta = inspectMetaDetection(metaRows);
  return {
    layout: layoutForDetection(missing, unexpected, headerIssues, meta.issues),
    schemaVersion: meta.schemaVersion,
    layoutName: meta.layoutName,
    tabs: { observed, missing, unexpected },
    headerIssues,
    meta,
  };
}
