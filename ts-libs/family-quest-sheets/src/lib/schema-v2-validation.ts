import {
  DomainValidationError,
  parseIsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import {
  decodeAbilityRowV2,
  decodeAdventureRowV2,
  decodeAssetRowV2,
  decodeCampaignRowV2,
  decodeCharacterRowV2,
  decodeGuideBlockRowV2,
  decodeInventoryRowV2,
  decodeInvitationRowV2,
  decodeLocationRowV2,
  decodeMemberRowV2,
  decodeMetaRowV2,
  decodeMutationJournalRowV2,
  decodePromptRowV2,
  decodeQuestMilestoneRowV2,
  decodeQuestProgressRowV2,
  decodeQuestRowV2,
  decodeRequestRowV2,
  decodeRevisionRowV2,
  decodeVillainRowV2,
} from './rows';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_SHEET_NAMES,
  FAMILY_QUEST_V2_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_NAMES,
  type FamilyQuestV2SheetName,
} from './schema';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  loadCanonicalFamilyQuestSchemaContract,
} from './schema-contract';
import type { GoogleSheetsTransport } from './transport';

const V2_ROW_DECODERS: Readonly<
  Record<FamilyQuestV2SheetName, (row: readonly string[]) => unknown>
> = {
  Characters: decodeCharacterRowV2,
  Abilities: decodeAbilityRowV2,
  Quests: decodeQuestRowV2,
  QuestProgress: decodeQuestProgressRowV2,
  QuestMilestones: decodeQuestMilestoneRowV2,
  Adventures: decodeAdventureRowV2,
  Inventory: decodeInventoryRowV2,
  Locations: decodeLocationRowV2,
  Villains: decodeVillainRowV2,
  Prompts: decodePromptRowV2,
  Campaign: decodeCampaignRowV2,
  Members: decodeMemberRowV2,
  Invitations: decodeInvitationRowV2,
  Revisions: decodeRevisionRowV2,
  Requests: decodeRequestRowV2,
  Assets: decodeAssetRowV2,
  GuideBlocks: decodeGuideBlockRowV2,
  Meta: decodeMetaRowV2,
  MutationJournal: decodeMutationJournalRowV2,
};

const META_REQUIRED_KEYS = [
  'schemaVersion',
  'initializedAt',
  'schemaDigest',
  'layoutName',
] as const;

const TARGET_LAYOUT_NAME = 'family-quest';

function trimTrailingEmpty(values: readonly string[]): string[] {
  const result = [...values];
  while (result.length > 0 && result[result.length - 1] === '') {
    result.pop();
  }
  return result;
}

function sameStringSet(
  left: readonly string[],
  right: readonly string[],
): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return (
    leftSet.size === rightSet.size &&
    [...leftSet].every((value) => rightSet.has(value))
  );
}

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

export function inspectFamilyQuestHeader(
  sheet: string,
  expected: readonly string[],
  headerRow: readonly string[] | undefined,
): FamilyQuestHeaderIssue | null {
  if (headerRow === undefined) {
    return { sheet, kind: 'missing-header' };
  }
  const actual = trimTrailingEmpty(headerRow);
  const counts = new Map<string, number>();
  for (const column of actual) {
    counts.set(column, (counts.get(column) ?? 0) + 1);
  }
  const duplicateColumns = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([column]) => column);
  if (duplicateColumns.length > 0) {
    return { sheet, kind: 'duplicate-column', duplicateColumns };
  }
  const missingColumns = expected.filter((column) => !actual.includes(column));
  const unexpectedColumns = actual.filter(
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
    return {
      sheet,
      kind: 'unexpected-column',
      unexpectedColumns,
    };
  }
  if (
    actual.length !== expected.length ||
    actual.some((column, index) => column !== expected[index])
  ) {
    return { sheet, kind: 'reordered-columns' };
  }
  if (!sameStringSet(actual, expected)) {
    return { sheet, kind: 'missing-column', missingColumns: expected };
  }
  return null;
}

export function assertFamilyQuestV2SheetHeader(
  sheet: FamilyQuestV2SheetName,
  headerRow: readonly string[] | undefined,
): void {
  const issue = inspectFamilyQuestHeader(
    sheet,
    FAMILY_QUEST_V2_SHEET_HEADERS[sheet],
    headerRow,
  );
  if (issue !== null) {
    throw new DomainValidationError(
      `Family Quest v2 sheet ${sheet} has ${issue.kind.replace('-', ' ')}.`,
      { field: `${sheet}.headers` },
    );
  }
}

function normalizeTableRows(
  sheet: FamilyQuestV2SheetName,
  rows: readonly (readonly string[])[],
): string[][] {
  if (rows.length === 0) {
    throw new DomainValidationError(
      `Family Quest v2 sheet ${sheet} is missing headers.`,
      { field: `${sheet}.headers` },
    );
  }
  assertFamilyQuestV2SheetHeader(sheet, rows[0]);
  const width = FAMILY_QUEST_V2_SHEET_HEADERS[sheet].length;
  const normalized: string[][] = [];
  rows.forEach((rawRow, index) => {
    for (const cell of rawRow) {
      if (typeof cell !== 'string') {
        throw new DomainValidationError(
          `Family Quest v2 sheet ${sheet} row ${index + 1} has a non-string cell.`,
          { field: `${sheet}.row` },
        );
      }
    }
    if (rawRow.every((cell) => cell === '')) {
      return;
    }
    if (
      rawRow.length > width &&
      rawRow.slice(width).some((cell) => cell !== '')
    ) {
      throw new DomainValidationError(
        `Family Quest v2 sheet ${sheet} row ${index + 1} has extra populated columns.`,
        { field: `${sheet}.row` },
      );
    }
    const row = rawRow.slice(0, width);
    normalized.push([
      ...row,
      ...new Array<string>(width - row.length).fill(''),
    ]);
  });
  return normalized;
}

export interface ValidatedFamilyQuestV2Table {
  readonly rows: readonly unknown[];
}

function primaryKeyFor(sheet: FamilyQuestV2SheetName): string {
  return loadCanonicalFamilyQuestSchemaContract().contract.target.sheets[sheet]
    .primaryKey;
}

export function validateFamilyQuestV2Table(
  sheet: FamilyQuestV2SheetName,
  rows: readonly (readonly string[])[],
): ValidatedFamilyQuestV2Table {
  const allRows = normalizeTableRows(sheet, rows);
  const [header, ...dataRows] = allRows;
  if (header !== undefined) {
    assertFamilyQuestV2SheetHeader(sheet, header);
  }
  const primaryKey = primaryKeyFor(sheet);
  const seen = new Set<string>();
  const decoded: unknown[] = [];
  for (const row of dataRows) {
    const record = V2_ROW_DECODERS[sheet](row);
    const key = (record as Record<string, unknown>)[primaryKey];
    if (typeof key !== 'string' || key === '') {
      throw new DomainValidationError(
        `Family Quest v2 sheet ${sheet} row is missing primary key ${primaryKey}.`,
        { field: `${sheet}.${primaryKey}` },
      );
    }
    if (seen.has(key)) {
      throw new DomainValidationError(
        `Family Quest v2 sheet ${sheet} has duplicate primary key ${primaryKey}.`,
        { field: `${sheet}.${primaryKey}` },
      );
    }
    seen.add(key);
    decoded.push(record);
  }
  return { rows: decoded };
}

function validateMetaRows(
  rows: readonly { key: string; value: string }[],
): void {
  const seen = new Set<string>();
  const values = new Map<string, string>();
  for (const row of rows) {
    if (seen.has(row.key)) {
      throw new DomainValidationError('Meta contains a duplicate key.', {
        field: 'Meta.key',
      });
    }
    seen.add(row.key);
    values.set(row.key, row.value);
  }
  for (const required of META_REQUIRED_KEYS) {
    if (!values.has(required)) {
      throw new DomainValidationError(
        `Meta is missing required key ${required}.`,
        { field: `Meta.${required}` },
      );
    }
  }
  for (const key of values.keys()) {
    if (!(META_REQUIRED_KEYS as readonly string[]).includes(key)) {
      throw new DomainValidationError(`Meta contains unexpected key ${key}.`, {
        field: 'Meta.key',
      });
    }
  }
  if (values.get('schemaVersion') !== '2') {
    throw new DomainValidationError('Meta schemaVersion must be 2.', {
      field: 'Meta.schemaVersion',
    });
  }
  if (values.get('layoutName') !== TARGET_LAYOUT_NAME) {
    throw new DomainValidationError(
      `Meta layoutName must be ${TARGET_LAYOUT_NAME}.`,
      { field: 'Meta.layoutName' },
    );
  }
  if (values.get('schemaDigest') !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST) {
    throw new DomainValidationError(
      'Meta schemaDigest must match the bundled canonical schema.',
      { field: 'Meta.schemaDigest' },
    );
  }
  try {
    parseIsoDateTime(values.get('initializedAt'), 'Meta.initializedAt');
  } catch {
    throw new DomainValidationError(
      'Meta initializedAt must be an ISO UTC timestamp.',
      { field: 'Meta.initializedAt' },
    );
  }
}

export function validateFamilyQuestV2Tables(
  tables: Readonly<
    Partial<Record<FamilyQuestV2SheetName, readonly (readonly string[])[]>>
  >,
): Record<FamilyQuestV2SheetName, readonly unknown[]> {
  for (const key of Object.keys(tables)) {
    if (!(FAMILY_QUEST_V2_SHEET_NAMES as readonly string[]).includes(key)) {
      throw new DomainValidationError(
        `Family Quest v2 schema contains unexpected sheet ${key}.`,
        { field: `${key}.unexpected` },
      );
    }
  }
  const decoded: Partial<Record<FamilyQuestV2SheetName, readonly unknown[]>> =
    {};
  for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
    const rows = tables[name];
    if (rows === undefined) {
      throw new DomainValidationError(
        `Family Quest v2 schema is missing sheet ${name}.`,
        { field: `${name}.missing` },
      );
    }
    const validated = validateFamilyQuestV2Table(name, rows);
    decoded[name] = validated.rows;
  }
  validateMetaRows(decoded.Meta as readonly { key: string; value: string }[]);
  return decoded as Record<FamilyQuestV2SheetName, readonly unknown[]>;
}

export interface ValidatedFamilyQuestV2Schema {
  readonly schemaVersion: 2;
  readonly schemaDigest: string;
  readonly layoutName: string;
  readonly tables: Readonly<Record<FamilyQuestV2SheetName, readonly unknown[]>>;
}

export async function validateFamilyQuestV2Schema(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
): Promise<ValidatedFamilyQuestV2Schema> {
  const metadata = await transport.getSpreadsheet(spreadsheetId);
  const titles = metadata.sheets.map((sheet) => sheet.properties.title);
  const titleSet = new Set(titles);
  for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
    if (!titleSet.has(name)) {
      throw new DomainValidationError(
        `Family Quest v2 schema is missing sheet ${name}.`,
        { field: `${name}.missing` },
      );
    }
  }
  for (const title of titles) {
    if (!(FAMILY_QUEST_V2_SHEET_NAMES as readonly string[]).includes(title)) {
      throw new DomainValidationError(
        `Family Quest v2 schema contains unexpected sheet ${title}.`,
        { field: `${title}.unexpected` },
      );
    }
  }
  const valueRanges = await transport.batchGetValues(
    spreadsheetId,
    FAMILY_QUEST_V2_SHEET_NAMES.map((name) => `${name}!A1:Z`),
  );
  const tables: Partial<
    Record<FamilyQuestV2SheetName, readonly (readonly string[])[]>
  > = {};
  for (const range of valueRanges) {
    const name = range.range.split('!')[0] as FamilyQuestV2SheetName;
    tables[name] = range.values ?? [];
  }
  const validatedTables = validateFamilyQuestV2Tables(tables);
  return {
    schemaVersion: 2,
    schemaDigest: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
    layoutName: TARGET_LAYOUT_NAME,
    tables: validatedTables,
  };
}

export type FamilyQuestSchemaLayout =
  | 'empty'
  | 'legacy-live-17-tab'
  | 'repository-v1'
  | 'target-v2'
  | 'unknown';

export interface FamilyQuestMetaDetection {
  readonly schemaVersion: number | null;
  readonly layoutName: string | null;
  readonly schemaDigest: string | null;
  readonly initializedAt: string | null;
  readonly issues: readonly string[];
}

export interface FamilyQuestSchemaDetectionReport {
  readonly layout: FamilyQuestSchemaLayout;
  readonly schemaVersion: number | null;
  readonly layoutName: string | null;
  readonly tabs: {
    readonly observed: readonly string[];
    readonly missing: readonly string[];
    readonly unexpected: readonly string[];
  };
  readonly headerIssues: readonly FamilyQuestHeaderIssue[];
  readonly meta: FamilyQuestMetaDetection;
}

function inspectMetaValues(
  metaRows: readonly (readonly string[])[] | undefined,
): FamilyQuestMetaDetection {
  const issues: string[] = [];
  if (metaRows === undefined) {
    return {
      schemaVersion: null,
      layoutName: null,
      schemaDigest: null,
      initializedAt: null,
      issues: ['missing'],
    };
  }
  const header = metaRows[0];
  if (header === undefined) {
    issues.push('missing-header');
  }
  const values = new Map<string, string>();
  const duplicateKeys = new Set<string>();
  for (const row of metaRows.slice(1)) {
    if (row.every((cell) => cell === '')) {
      continue;
    }
    const key = row[0] ?? '';
    const value = row[1] ?? '';
    if (key === '') {
      issues.push('invalid-row');
      continue;
    }
    if (values.has(key)) {
      duplicateKeys.add(key);
    } else {
      values.set(key, value);
    }
  }
  for (const key of duplicateKeys) {
    issues.push(`duplicate-key:${key}`);
  }
  const rawVersion = values.get('schemaVersion');
  let schemaVersion: number | null = null;
  if (rawVersion === undefined) {
    issues.push('missing-schemaVersion');
  } else if (!/^(?:0|[1-9][0-9]*)$/.test(rawVersion)) {
    issues.push('invalid-schemaVersion');
  } else {
    schemaVersion = Number.parseInt(rawVersion, 10);
  }
  const layoutName = values.get('layoutName') ?? null;
  const schemaDigest = values.get('schemaDigest') ?? null;
  const initializedAt = values.get('initializedAt') ?? null;
  if (
    schemaDigest !== null &&
    schemaDigest !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST
  ) {
    issues.push('digest-mismatch');
  }
  if (initializedAt !== null) {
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

interface LayoutDefinition {
  readonly layout: Exclude<FamilyQuestSchemaLayout, 'empty' | 'unknown'>;
  readonly sheets: Readonly<Record<string, readonly string[]>>;
}

function finalizeMetaDetection(
  meta: FamilyQuestMetaDetection,
  layout: FamilyQuestSchemaLayout,
  hadMeta: boolean,
): FamilyQuestMetaDetection {
  if (layout === 'target-v2') {
    const issues = new Set(meta.issues);
    if (!issues.has('missing-schemaVersion') && meta.schemaVersion !== 2) {
      issues.add('schema-version-mismatch');
    }
    if (meta.initializedAt === null) {
      issues.add('missing-initializedAt');
    }
    if (meta.schemaDigest === null) {
      issues.add('missing-schemaDigest');
    } else if (meta.schemaDigest !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST) {
      issues.add('digest-mismatch');
    }
    if (meta.layoutName === null) {
      issues.add('missing-layoutName');
    } else if (meta.layoutName !== TARGET_LAYOUT_NAME) {
      issues.add('layout-name-mismatch');
    }
    return { ...meta, issues: [...issues] };
  }
  if (layout === 'repository-v1') {
    const issues = new Set(meta.issues);
    if (
      meta.schemaVersion !== null &&
      meta.schemaVersion !== 0 &&
      meta.schemaVersion !== 1
    ) {
      issues.add('schema-version-mismatch');
    }
    return { ...meta, issues: [...issues] };
  }
  if (layout === 'legacy-live-17-tab' && hadMeta) {
    return {
      ...meta,
      issues: [...new Set([...meta.issues, 'unexpected-meta'])],
    };
  }
  return meta;
}

function layoutDefinitions(): readonly LayoutDefinition[] {
  const contract = loadCanonicalFamilyQuestSchemaContract().contract;
  const targetSheets: Record<string, readonly string[]> = {};
  for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
    targetSheets[name] = FAMILY_QUEST_V2_SHEET_HEADERS[name];
  }
  const v1Sheets: Record<string, readonly string[]> = {};
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    v1Sheets[name] = FAMILY_QUEST_SHEET_HEADERS[name];
  }
  return [
    { layout: 'target-v2', sheets: targetSheets },
    { layout: 'repository-v1', sheets: v1Sheets },
    { layout: 'legacy-live-17-tab', sheets: contract.baseline.sheets },
  ];
}

function scoreLayout(
  definition: LayoutDefinition,
  headers: Readonly<Record<string, readonly string[] | undefined>>,
  observedSet: ReadonlySet<string>,
): {
  readonly score: number;
  readonly headerIssues: readonly FamilyQuestHeaderIssue[];
} {
  let score = 0;
  const headerIssues: FamilyQuestHeaderIssue[] = [];
  for (const [sheet, expected] of Object.entries(definition.sheets)) {
    if (!observedSet.has(sheet)) {
      score += expected.length + 1;
      continue;
    }
    const issue = inspectFamilyQuestHeader(sheet, expected, headers[sheet]);
    if (issue !== null) {
      score += Math.max(1, issue.missingColumns?.length ?? 0);
      headerIssues.push(issue);
    }
  }
  return { score, headerIssues };
}

export async function detectFamilyQuestSchemaLayout(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
): Promise<FamilyQuestSchemaDetectionReport> {
  const metadata = await transport.getSpreadsheet(spreadsheetId);
  const observed = metadata.sheets.map((sheet) => sheet.properties.title);
  if (observed.length === 0) {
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
  const headerRanges = await transport.batchGetValues(
    spreadsheetId,
    observed.map((name) => `${name}!A1:ZZ1`),
  );
  const headers: Record<string, readonly string[] | undefined> = {};
  for (const range of headerRanges) {
    const name = range.range.split('!')[0] as string;
    const firstRow = range.values?.[0];
    headers[name] = firstRow === undefined ? undefined : [...firstRow];
  }
  let metaRows: readonly (readonly string[])[] | undefined;
  if (observed.includes('Meta')) {
    const metaRanges = await transport.batchGetValues(spreadsheetId, [
      'Meta!A1:Z',
    ]);
    metaRows = metaRanges[0]?.values;
  }
  const meta = inspectMetaValues(metaRows);
  const observedSet = new Set(observed);
  const allHeadersEmpty = observed.every((name) => {
    const header = headers[name];
    return header === undefined || header.every((cell) => cell === '');
  });
  if (allHeadersEmpty && metaRows === undefined) {
    return {
      layout: 'empty',
      schemaVersion: meta.schemaVersion,
      layoutName: meta.layoutName,
      tabs: { observed, missing: [], unexpected: [] },
      headerIssues: [],
      meta,
    };
  }

  const definitions = layoutDefinitions();
  let matched: LayoutDefinition | undefined;
  for (const definition of definitions) {
    const expectedNames = Object.keys(definition.sheets);
    const allPresent = expectedNames.every((name) => observedSet.has(name));
    if (!allPresent) {
      continue;
    }
    const allHeadersMatch = expectedNames.every(
      (name) =>
        inspectFamilyQuestHeader(
          name,
          definition.sheets[name] as readonly string[],
          headers[name],
        ) === null,
    );
    if (allHeadersMatch) {
      matched = definition;
      break;
    }
  }

  if (matched !== undefined) {
    const expectedNames = Object.keys(matched.sheets);
    const expectedSet = new Set(expectedNames);
    const headerIssues = expectedNames
      .map((name) =>
        inspectFamilyQuestHeader(
          name,
          matched.sheets[name] as readonly string[],
          headers[name],
        ),
      )
      .filter((issue): issue is FamilyQuestHeaderIssue => issue !== null);
    const finalizedMeta = finalizeMetaDetection(
      meta,
      matched.layout,
      metaRows !== undefined,
    );
    return {
      layout: matched.layout,
      schemaVersion: meta.schemaVersion,
      layoutName: meta.layoutName,
      tabs: {
        observed,
        missing: [],
        unexpected: observed.filter((name) => !expectedSet.has(name)),
      },
      headerIssues,
      meta: finalizedMeta,
    };
  }

  let best:
    | {
        readonly definition: LayoutDefinition;
        readonly score: number;
        readonly headerIssues: readonly FamilyQuestHeaderIssue[];
      }
    | undefined;
  for (const definition of definitions) {
    const result = scoreLayout(definition, headers, observedSet);
    if (best === undefined || result.score < best.score) {
      best = { definition, ...result };
    }
  }
  const expectedNames =
    best === undefined ? [] : Object.keys(best.definition.sheets);
  const expectedSet = new Set(expectedNames);
  return {
    layout: 'unknown',
    schemaVersion: meta.schemaVersion,
    layoutName: meta.layoutName,
    tabs: {
      observed,
      missing: expectedNames.filter((name) => !observedSet.has(name)),
      unexpected: observed.filter((name) => !expectedSet.has(name)),
    },
    headerIssues: best?.headerIssues ?? [],
    meta: finalizeMetaDetection(meta, 'unknown', metaRows !== undefined),
  };
}
