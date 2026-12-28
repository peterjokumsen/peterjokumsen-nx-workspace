import {
  AuthorizationError,
  DomainValidationError,
  createDeterministicClock,
  parseIsoDateTime,
  type Clock,
  type IsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import { createHash } from 'node:crypto';
import {
  FAMILY_QUEST_V2_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_NAMES,
  type FamilyQuestV2SheetName,
} from './schema';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  loadCanonicalFamilyQuestSchemaContract,
  sha256Hex,
} from './schema-contract';
import {
  decodeFamilyQuestV2Row,
  detectFamilyQuestSchemaLayout,
  inspectFamilyQuestHeader,
  validateFamilyQuestV2Schema,
  validateFamilyQuestV2Table,
  validateFamilyQuestV2Tables,
  type FamilyQuestSchemaDetectionReport,
} from './schema-v2-validation';
import type { WriteSerializer } from './serializer';
import type { GoogleSheetsTransport } from './transport';

export type FamilyQuestMigrationSourceLayout =
  | 'legacy-live-17-tab'
  | 'repository-v1';

export interface FamilyQuestMigrationIssue {
  readonly tab: string;
  readonly rowNumber: number | null;
  readonly code: string;
  readonly field?: string;
}

export interface FamilyQuestMigrationNotice {
  readonly tab: string;
  readonly rowNumber: number | null;
  readonly code: string;
  readonly field?: string;
}

export interface FamilyQuestMigrationBackup {
  readonly sourceLayout: FamilyQuestMigrationSourceLayout;
  readonly sourceSchemaVersion: number | null;
  readonly exportedAt: IsoDateTime;
  readonly tables: Readonly<Record<string, string[][]>>;
  readonly checksumSha256: string;
}

export interface FamilyQuestMigrationPlan {
  readonly sourceLayout: FamilyQuestMigrationSourceLayout;
  readonly sourceSchemaVersion: number | null;
  readonly targetSchemaVersion: 2;
  readonly tables: Readonly<Record<FamilyQuestV2SheetName, string[][]>>;
  readonly checksumSha256: string;
  readonly unresolved: readonly FamilyQuestMigrationIssue[];
  readonly notices: readonly FamilyQuestMigrationNotice[];
}

export interface FamilyQuestMigrationResult {
  readonly migrated: boolean;
  readonly schemaVersion: 2;
  readonly fromLayout: FamilyQuestMigrationSourceLayout | 'target-v2';
  readonly fromSchemaVersion: number | null;
  readonly backup: FamilyQuestMigrationBackup | null;
  readonly readbackChecksumSha256: string;
  readonly notices: readonly FamilyQuestMigrationNotice[];
}

export interface FamilyQuestMigrationOptions {
  readonly transport: GoogleSheetsTransport;
  readonly spreadsheetId: string;
  readonly clock?: Clock;
}

export interface FamilyQuestMigrationApplyOptions
  extends FamilyQuestMigrationOptions {
  readonly serializer?: WriteSerializer;
}

function sourceLayoutNames(
  layout: FamilyQuestMigrationSourceLayout,
): readonly string[] {
  const contract = loadCanonicalFamilyQuestSchemaContract().contract;
  return layout === 'repository-v1'
    ? Object.keys(contract.repositoryV1.sheets)
    : Object.keys(contract.baseline.sheets);
}

function sourceLayoutHeaders(
  layout: FamilyQuestMigrationSourceLayout,
): Readonly<Record<string, readonly string[]>> {
  const contract = loadCanonicalFamilyQuestSchemaContract().contract;
  return layout === 'repository-v1'
    ? contract.repositoryV1.sheets
    : contract.baseline.sheets;
}

function targetTablesWithHeaders(): Record<FamilyQuestV2SheetName, string[][]> {
  const tables = {} as Record<FamilyQuestV2SheetName, string[][]>;
  for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
    tables[name] = [[...FAMILY_QUEST_V2_SHEET_HEADERS[name]]];
  }
  return tables;
}

function targetTablesChecksum(
  tables: Readonly<Record<FamilyQuestV2SheetName, string[][]>>,
): string {
  return sha256Hex(
    JSON.stringify(
      FAMILY_QUEST_V2_SHEET_NAMES.map((name) => [name, tables[name]]),
    ),
  );
}

function backupChecksum(
  backup: Omit<FamilyQuestMigrationBackup, 'checksumSha256'>,
): string {
  const names = Object.keys(backup.tables).sort((left, right) =>
    left.localeCompare(right),
  );
  return createHash('sha256')
    .update(
      JSON.stringify({
        sourceLayout: backup.sourceLayout,
        sourceSchemaVersion: backup.sourceSchemaVersion,
        tables: names.map((name) => [name, backup.tables[name]]),
      }),
    )
    .digest('hex');
}

async function readRawTables(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
  names: readonly string[],
): Promise<Record<string, string[][]>> {
  const result: Record<string, string[][]> = {};
  for (const name of names) {
    result[name] = [];
  }
  if (names.length === 0) {
    return result;
  }
  const valueRanges = await transport.batchGetValues(
    spreadsheetId,
    names.map((name) => `${name}!A1:Z`),
  );
  for (const range of valueRanges) {
    const name = range.range.split('!')[0] as string;
    result[name] = (range.values ?? []).map((row) => [...row]);
  }
  return result;
}

interface SourceRowEntry {
  readonly row: string[];
  readonly rowNumber: number;
}

function normalizeSourceTables(
  layout: FamilyQuestMigrationSourceLayout,
  rawTables: Readonly<Record<string, string[][]>>,
  issues: FamilyQuestMigrationIssue[],
): {
  readonly tables: Record<string, string[][]>;
  readonly rows: Record<string, SourceRowEntry[]>;
} {
  const headersByTab = sourceLayoutHeaders(layout);
  const tables: Record<string, string[][]> = {};
  const rowsByTab: Record<string, SourceRowEntry[]> = {};
  for (const [name, expectedHeaders] of Object.entries(headersByTab)) {
    const rawRows = rawTables[name] ?? [];
    const headerIssue = inspectFamilyQuestHeader(
      name,
      expectedHeaders,
      rawRows[0],
    );
    if (headerIssue !== null) {
      throw new DomainValidationError(
        `Family Quest source sheet ${name} has ${headerIssue.kind.replace('-', ' ')}.`,
        { field: `${name}.headers` },
      );
    }
    const width = expectedHeaders.length;
    const header = [...expectedHeaders];
    const dataRows: string[][] = [];
    const entries: SourceRowEntry[] = [];
    for (let index = 1; index < rawRows.length; index += 1) {
      const rawRow = rawRows[index] as string[];
      if (rawRow.every((cell) => cell === '')) {
        continue;
      }
      const rowNumber = index + 1;
      if (
        rawRow.length > width &&
        rawRow.slice(width).some((cell) => cell !== '')
      ) {
        issues.push({
          tab: name,
          rowNumber,
          code: 'source-row-extra-columns',
        });
      }
      const row = [
        ...rawRow.slice(0, width),
        ...new Array<string>(Math.max(0, width - rawRow.length)).fill(''),
      ];
      dataRows.push(row);
      entries.push({ row, rowNumber });
    }
    tables[name] = [header, ...dataRows];
    rowsByTab[name] = entries;
  }
  return { tables, rows: rowsByTab };
}

function getterFor(
  headers: readonly string[],
  row: readonly string[],
): (name: string) => string {
  const indexes = new Map(headers.map((header, index) => [header, index]));
  return (name: string) => {
    const index = indexes.get(name);
    return index === undefined ? '' : (row[index] ?? '');
  };
}

function mapByHeader(
  sourceHeaders: readonly string[],
  targetHeaders: readonly string[],
  row: readonly string[],
): string[] {
  const get = getterFor(sourceHeaders, row);
  return targetHeaders.map((header) => get(header));
}

function normalizeJsonCell(value: string): string {
  if (value === '') {
    return '';
  }
  try {
    return JSON.stringify(JSON.parse(value) as unknown);
  } catch {
    return value;
  }
}

function normalizeJsonColumns(
  row: readonly string[],
  headers: readonly string[],
  columns: readonly string[],
): string[] {
  return row.map((value, index) =>
    columns.includes(headers[index] as string)
      ? normalizeJsonCell(value)
      : value,
  );
}

function setDefaultRevision(
  row: readonly string[],
  headers: readonly string[],
  rowNumber: number,
  tab: FamilyQuestV2SheetName,
  notices: FamilyQuestMigrationNotice[],
): string[] {
  const revisionIndex = headers.indexOf('revision');
  if (revisionIndex === -1 || (row[revisionIndex] ?? '') !== '') {
    return [...row];
  }
  const result = [...row];
  result[revisionIndex] = '1';
  notices.push({
    tab,
    rowNumber,
    code: 'defaulted-initial-revision',
    field: 'revision',
  });
  return result;
}

function validateMappedRow(
  tab: FamilyQuestV2SheetName,
  row: readonly string[],
  rowNumber: number | null,
  issues: FamilyQuestMigrationIssue[],
): void {
  try {
    decodeFamilyQuestV2Row(tab, row);
  } catch (error) {
    const field =
      error instanceof DomainValidationError &&
      typeof error.details?.['field'] === 'string'
        ? error.details['field']
        : undefined;
    issues.push({
      tab,
      rowNumber,
      code: 'unresolved-row',
      ...(field === undefined ? {} : { field }),
    });
  }
}

interface BuiltPlan {
  readonly plan: FamilyQuestMigrationPlan;
  readonly sourceTables: Readonly<Record<string, string[][]>>;
  readonly detection: FamilyQuestSchemaDetectionReport;
}

function collectSourceMetaValues(
  layout: FamilyQuestMigrationSourceLayout,
  sourceTables: Readonly<Record<string, string[][]>>,
  issues: FamilyQuestMigrationIssue[],
): Map<string, string> {
  const values = new Map<string, string>();
  if (layout !== 'repository-v1') {
    return values;
  }
  const duplicate = new Set<string>();
  for (const row of (sourceTables['Meta'] ?? []).slice(1)) {
    const key = row[0] ?? '';
    const value = row[1] ?? '';
    if (key === '') {
      continue;
    }
    if (values.has(key)) {
      duplicate.add(key);
    } else {
      values.set(key, value);
    }
    if (key !== 'schemaVersion' && key !== 'initializedAt') {
      issues.push({
        tab: 'Meta',
        rowNumber: null,
        code: 'unexpected-meta-key',
        field: key,
      });
    }
  }
  for (const key of duplicate) {
    issues.push({
      tab: 'Meta',
      rowNumber: null,
      code: 'duplicate-meta-key',
      field: key,
    });
  }
  return values;
}

function resolveInitializedAt(
  values: ReadonlyMap<string, string>,
  clock: Clock,
  issues: FamilyQuestMigrationIssue[],
): string {
  const sourceInitializedAt = values.get('initializedAt');
  if (sourceInitializedAt === undefined) {
    return clock.now();
  }
  try {
    return parseIsoDateTime(sourceInitializedAt, 'Meta.initializedAt');
  } catch {
    issues.push({
      tab: 'Meta',
      rowNumber: null,
      code: 'invalid-meta-initializedAt',
      field: 'Meta.initializedAt',
    });
    return clock.now();
  }
}

function buildMetaRows(
  layout: FamilyQuestMigrationSourceLayout,
  sourceTables: Readonly<Record<string, string[][]>>,
  clock: Clock,
  issues: FamilyQuestMigrationIssue[],
): string[][] {
  const values = collectSourceMetaValues(layout, sourceTables, issues);
  const initializedAt = resolveInitializedAt(values, clock, issues);
  return [
    ['key', 'value'],
    ['schemaVersion', '2'],
    ['layoutName', 'family-quest'],
    ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
    ['initializedAt', initializedAt],
  ];
}

type AddMappedRow = (
  tab: FamilyQuestV2SheetName,
  mapped: string[],
  rowNumber: number,
) => void;

const V1_QUEST_PROGRESS_FIELDS: Readonly<Record<string, string>> = {
  id: 'id',
  questId: 'questId',
  eventType: 'type',
  actorId: 'actorMemberId',
  occurredAt: 'occurredAt',
  revision: 'revision',
  note: 'note',
};

const V1_REVISION_FIELDS: Readonly<Record<string, string>> = {
  id: 'id',
  entityId: 'questId',
  actorId: 'actorMemberId',
  occurredAt: 'recordedAt',
  operation: 'action',
  newVersion: 'revision',
  schemaVersion: 'schemaVersion',
};

const V1_INVITATION_FIELDS: Readonly<Record<string, string>> = {
  id: 'id',
  recipientReference: 'recipientLabel',
  tokenHash: 'tokenHash',
  intendedRole: 'role',
  expiresAt: 'expiresAt',
  status: 'status',
  issuerId: 'issuedByMemberId',
  claimedBy: 'acceptedByMemberId',
  createdAt: 'issuedAt',
  recipientIdentityProvider: 'recipientIdentityProvider',
  recipientIdentitySubject: 'recipientIdentitySubject',
  revokedAt: 'revokedAt',
};

const V1_ASSET_FIELDS: Readonly<Record<string, string>> = {
  id: 'id',
  driveFileId: 'storageKey',
  sha256: 'checksumSha256',
  ownerMemberId: 'ownerMemberId',
  kind: 'kind',
  mediaType: 'mediaType',
  byteSize: 'byteSize',
  storageProvider: 'storageProvider',
  visibility: 'visibility',
  createdAt: 'createdAt',
};

const V1_JOURNAL_FIELDS: Readonly<Record<string, string>> = {
  requestKey: 'requestKey',
  actorKey: 'actorKey',
  idempotencyKey: 'idempotencyKey',
  operation: 'operation',
  status: 'status',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
};

function mapV1QuestProgressRow(
  headers: readonly string[],
  row: readonly string[],
): string[] {
  const get = getterFor(headers, row);
  return FAMILY_QUEST_V2_SHEET_HEADERS.QuestProgress.map((header) => {
    const source = V1_QUEST_PROGRESS_FIELDS[header];
    return source === undefined ? '' : get(source);
  });
}

function mapV1RevisionRow(
  headers: readonly string[],
  row: readonly string[],
): string[] {
  const get = getterFor(headers, row);
  return FAMILY_QUEST_V2_SHEET_HEADERS.Revisions.map((header) => {
    if (header === 'entityType') {
      return 'quest';
    }
    if (header === 'snapshot') {
      return normalizeJsonCell(get('snapshot'));
    }
    const source = V1_REVISION_FIELDS[header];
    return source === undefined ? '' : get(source);
  });
}

function mapV1InvitationRow(
  headers: readonly string[],
  row: readonly string[],
): string[] {
  const get = getterFor(headers, row);
  return FAMILY_QUEST_V2_SHEET_HEADERS.Invitations.map((header) => {
    const source = V1_INVITATION_FIELDS[header];
    return source === undefined ? '' : get(source);
  });
}

function mapV1AssetRow(
  headers: readonly string[],
  row: readonly string[],
): string[] {
  const get = getterFor(headers, row);
  const questId = get('questId');
  return FAMILY_QUEST_V2_SHEET_HEADERS.Assets.map((header) => {
    if (header === 'entityType') {
      return questId === '' ? '' : 'quest';
    }
    if (header === 'entityId') {
      return questId;
    }
    const source = V1_ASSET_FIELDS[header];
    return source === undefined ? '' : get(source);
  });
}

function mapV1JournalRow(
  headers: readonly string[],
  row: readonly string[],
  rowNumber: number,
  notices: FamilyQuestMigrationNotice[],
): string[] {
  const get = getterFor(headers, row);
  const rawFingerprint = get('fingerprint');
  let fingerprint = rawFingerprint;
  if (!/^[a-fA-F0-9]{64}$/.test(rawFingerprint)) {
    fingerprint = sha256Hex(rawFingerprint);
    notices.push({
      tab: 'MutationJournal',
      rowNumber,
      code: 'hashed-legacy-fingerprint',
      field: 'fingerprint',
    });
  }
  return FAMILY_QUEST_V2_SHEET_HEADERS.MutationJournal.map((header) => {
    if (header === 'fingerprint') {
      return fingerprint;
    }
    if (header === 'result') {
      return normalizeJsonCell(get('result'));
    }
    const source = V1_JOURNAL_FIELDS[header];
    return source === undefined ? '' : get(source);
  });
}

function addMappedRows(
  targetTab: FamilyQuestV2SheetName,
  sourceTab: string,
  source: {
    readonly rows: Record<string, SourceRowEntry[]>;
  },
  sourceHeaders: Readonly<Record<string, readonly string[]>>,
  addRow: AddMappedRow,
  mapRow: (
    headers: readonly string[],
    row: readonly string[],
    rowNumber: number,
  ) => string[],
): void {
  const headers = sourceHeaders[sourceTab] ?? [];
  for (const entry of source.rows[sourceTab] ?? []) {
    addRow(
      targetTab,
      mapRow(headers, entry.row, entry.rowNumber),
      entry.rowNumber,
    );
  }
}

function addLegacyRows(
  source: { readonly rows: Record<string, SourceRowEntry[]> },
  sourceHeaders: Readonly<Record<string, readonly string[]>>,
  addRow: AddMappedRow,
): void {
  for (const [sourceTab, headers] of Object.entries(sourceHeaders)) {
    if (
      !(FAMILY_QUEST_V2_SHEET_NAMES as readonly string[]).includes(sourceTab)
    ) {
      continue;
    }
    const targetTab = sourceTab as FamilyQuestV2SheetName;
    addMappedRows(
      targetTab,
      sourceTab,
      source,
      sourceHeaders,
      addRow,
      (rowHeaders, row) =>
        mapByHeader(rowHeaders, FAMILY_QUEST_V2_SHEET_HEADERS[targetTab], row),
    );
    void headers;
  }
}

function addV1Rows(
  source: { readonly rows: Record<string, SourceRowEntry[]> },
  sourceHeaders: Readonly<Record<string, readonly string[]>>,
  addRow: AddMappedRow,
  notices: FamilyQuestMigrationNotice[],
): void {
  const mapGeneric = (
    targetTab: FamilyQuestV2SheetName,
    sourceTab: string,
    transform?: (mapped: string[], rowNumber: number) => string[],
  ): void => {
    addMappedRows(
      targetTab,
      sourceTab,
      source,
      sourceHeaders,
      addRow,
      (headers, row, rowNumber) => {
        const base = mapByHeader(
          headers,
          FAMILY_QUEST_V2_SHEET_HEADERS[targetTab],
          row,
        );
        return transform === undefined ? base : transform(base, rowNumber);
      },
    );
  };
  mapGeneric('Members', 'Members');
  mapGeneric('Characters', 'Characters', (row, rowNumber) =>
    setDefaultRevision(
      row,
      FAMILY_QUEST_V2_SHEET_HEADERS.Characters,
      rowNumber,
      'Characters',
      notices,
    ),
  );
  mapGeneric('Quests', 'Quests', (row) =>
    normalizeJsonColumns(row, FAMILY_QUEST_V2_SHEET_HEADERS.Quests, [
      'completion',
      'completionHistory',
      'dispute',
      'disputeResolution',
    ]),
  );
  addMappedRows(
    'QuestProgress',
    'QuestProgress',
    source,
    sourceHeaders,
    addRow,
    mapV1QuestProgressRow,
  );
  addMappedRows(
    'Revisions',
    'Revisions',
    source,
    sourceHeaders,
    addRow,
    mapV1RevisionRow,
  );
  addMappedRows(
    'Invitations',
    'Invitations',
    source,
    sourceHeaders,
    addRow,
    mapV1InvitationRow,
  );
  addMappedRows(
    'Assets',
    'Assets',
    source,
    sourceHeaders,
    addRow,
    mapV1AssetRow,
  );
  addMappedRows(
    'MutationJournal',
    'Requests',
    source,
    sourceHeaders,
    addRow,
    (headers, row, rowNumber) =>
      mapV1JournalRow(headers, row, rowNumber, notices),
  );
  if ((source.rows['Requests'] ?? []).length > 0) {
    notices.push({
      tab: 'Requests',
      rowNumber: null,
      code: 'mapped-to-mutation-journal',
    });
  }
}

function appendDetectionIssues(
  detection: FamilyQuestSchemaDetectionReport,
  issues: FamilyQuestMigrationIssue[],
): void {
  for (const tab of detection.tabs.unexpected) {
    issues.push({ tab, rowNumber: null, code: 'unexpected-sheet' });
  }
  for (const headerIssue of detection.headerIssues) {
    issues.push({
      tab: headerIssue.sheet,
      rowNumber: null,
      code: `header-${headerIssue.kind}`,
    });
  }
}

function errorField(error: unknown): string | undefined {
  if (
    error instanceof DomainValidationError &&
    typeof error.details?.['field'] === 'string'
  ) {
    return error.details['field'];
  }
  return undefined;
}

function validatePlanMeta(
  targetTables: Record<FamilyQuestV2SheetName, string[][]>,
  issues: FamilyQuestMigrationIssue[],
): void {
  try {
    validateFamilyQuestV2Table('Meta', targetTables.Meta);
  } catch (error) {
    const field = errorField(error);
    issues.push({
      tab: 'Meta',
      rowNumber: null,
      code: 'invalid-meta',
      ...(field === undefined ? {} : { field }),
    });
  }
}

function validatePlanTables(
  targetTables: Record<FamilyQuestV2SheetName, string[][]>,
  issues: FamilyQuestMigrationIssue[],
): void {
  if (issues.length > 0) {
    return;
  }
  try {
    validateFamilyQuestV2Tables(targetTables);
  } catch (error) {
    const field = errorField(error);
    issues.push({
      tab: field?.split('.')[0] ?? 'schema',
      rowNumber: null,
      code: 'validation-failure',
      ...(field === undefined ? {} : { field }),
    });
  }
}

function createRowAdder(
  targetTables: Record<FamilyQuestV2SheetName, string[][]>,
  issues: FamilyQuestMigrationIssue[],
): AddMappedRow {
  return (tab, mapped, rowNumber) => {
    const expectedWidth = FAMILY_QUEST_V2_SHEET_HEADERS[tab].length;
    const normalized = [
      ...mapped.slice(0, expectedWidth),
      ...new Array<string>(Math.max(0, expectedWidth - mapped.length)).fill(''),
    ];
    targetTables[tab].push(normalized);
    validateMappedRow(tab, normalized, rowNumber, issues);
  };
}

async function buildMigrationPlan(
  options: FamilyQuestMigrationOptions,
): Promise<BuiltPlan> {
  const clock = options.clock ?? createDeterministicClock();
  const detection = await detectFamilyQuestSchemaLayout(
    options.transport,
    options.spreadsheetId,
  );
  if (
    detection.layout !== 'legacy-live-17-tab' &&
    detection.layout !== 'repository-v1'
  ) {
    throw new DomainValidationError(
      `Family Quest schema layout ${detection.layout} is not a migratable source.`,
      { field: 'schema.layout' },
    );
  }
  const layout: FamilyQuestMigrationSourceLayout = detection.layout;
  const issues: FamilyQuestMigrationIssue[] = [];
  const notices: FamilyQuestMigrationNotice[] = [];
  appendDetectionIssues(detection, issues);
  const rawTables = await readRawTables(
    options.transport,
    options.spreadsheetId,
    sourceLayoutNames(layout),
  );
  const source = normalizeSourceTables(layout, rawTables, issues);
  const targetTables = targetTablesWithHeaders();
  const sourceHeaders = sourceLayoutHeaders(layout);
  const addRow = createRowAdder(targetTables, issues);
  if (layout === 'legacy-live-17-tab') {
    addLegacyRows(source, sourceHeaders, addRow);
  } else {
    addV1Rows(source, sourceHeaders, addRow, notices);
  }
  targetTables.Meta = buildMetaRows(layout, source.tables, clock, issues);
  validatePlanMeta(targetTables, issues);
  validatePlanTables(targetTables, issues);
  return {
    plan: {
      sourceLayout: layout,
      sourceSchemaVersion: detection.schemaVersion,
      targetSchemaVersion: 2,
      tables: targetTables,
      checksumSha256: targetTablesChecksum(targetTables),
      unresolved: issues,
      notices,
    },
    sourceTables: source.tables,
    detection,
  };
}

export async function planFamilyQuestMigration(
  options: FamilyQuestMigrationOptions,
): Promise<FamilyQuestMigrationPlan> {
  return (await buildMigrationPlan(options)).plan;
}

function createMigrationBackup(
  built: BuiltPlan,
  clock: Clock,
): FamilyQuestMigrationBackup {
  const base: Omit<FamilyQuestMigrationBackup, 'checksumSha256'> = {
    sourceLayout: built.plan.sourceLayout,
    sourceSchemaVersion: built.plan.sourceSchemaVersion,
    exportedAt: clock.now(),
    tables: built.sourceTables,
  };
  return { ...base, checksumSha256: backupChecksum(base) };
}

function normalizeReadbackTable(
  expectedWidth: number,
  rows: readonly (readonly string[])[],
): string[][] {
  if (rows.length === 0) {
    return [];
  }
  const headerRow = rows[0] ?? [];
  const header = [
    ...headerRow.slice(0, expectedWidth),
    ...new Array<string>(Math.max(0, expectedWidth - headerRow.length)).fill(
      '',
    ),
  ];
  const normalizedRows: string[][] = [header];
  for (const rawRow of rows.slice(1)) {
    if (rawRow.every((cell) => cell === '')) {
      continue;
    }
    normalizedRows.push([
      ...rawRow.slice(0, expectedWidth),
      ...new Array<string>(Math.max(0, expectedWidth - rawRow.length)).fill(''),
    ]);
  }
  return normalizedRows;
}

function normalizeReadbackTables(
  tables: Readonly<Partial<Record<FamilyQuestV2SheetName, string[][]>>>,
): Record<FamilyQuestV2SheetName, string[][]> {
  const result = {} as Record<FamilyQuestV2SheetName, string[][]>;
  for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
    result[name] = normalizeReadbackTable(
      FAMILY_QUEST_V2_SHEET_HEADERS[name].length,
      tables[name] ?? [],
    );
  }
  return result;
}

function normalizeSourceReadbackTables(
  layout: FamilyQuestMigrationSourceLayout,
  tables: Readonly<Record<string, string[][]>>,
): Record<string, string[][]> {
  const headers = sourceLayoutHeaders(layout);
  const result: Record<string, string[][]> = {};
  for (const [name, expected] of Object.entries(headers)) {
    result[name] = normalizeReadbackTable(expected.length, tables[name] ?? []);
  }
  return result;
}

async function readTargetReadback(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
  names: readonly FamilyQuestV2SheetName[],
): Promise<Record<string, string[][]>> {
  const raw = await readRawTables(transport, spreadsheetId, names);
  return normalizeReadbackTables(raw);
}

function padForWrite(
  rows: readonly (readonly string[])[],
  minimumRows: number,
  minimumColumns: number,
): string[][] {
  const width = Math.max(minimumColumns, ...rows.map((row) => row.length));
  const paddedRows = rows.map((row) => [
    ...row,
    ...new Array<string>(Math.max(0, width - row.length)).fill(''),
  ]);
  const blankRow = new Array<string>(width).fill('');
  while (paddedRows.length < minimumRows) {
    paddedRows.push([...blankRow]);
  }
  return paddedRows;
}

function currentDimensions(
  rawTables: Readonly<Record<string, string[][]>>,
): Record<string, { rows: number; columns: number }> {
  const result: Record<string, { rows: number; columns: number }> = {};
  for (const [name, rows] of Object.entries(rawTables)) {
    let columns = 0;
    for (const row of rows) {
      columns = Math.max(columns, row.length);
    }
    result[name] = { rows: rows.length, columns };
  }
  return result;
}

async function rollbackLocked(
  options: FamilyQuestMigrationApplyOptions,
  backup: FamilyQuestMigrationBackup,
): Promise<void> {
  if (
    backup.sourceLayout !== 'legacy-live-17-tab' &&
    backup.sourceLayout !== 'repository-v1'
  ) {
    throw new DomainValidationError(
      'Unsupported Family Quest migration backup layout.',
      { field: 'backup.sourceLayout' },
    );
  }
  if (backupChecksum(backup) !== backup.checksumSha256) {
    throw new DomainValidationError(
      'Family Quest migration backup checksum does not match its tables.',
      { field: 'backup.checksumSha256' },
    );
  }
  const sourceNames = sourceLayoutNames(backup.sourceLayout);
  const sourceHeaders = sourceLayoutHeaders(backup.sourceLayout);
  if (
    Object.keys(backup.tables).length !== sourceNames.length ||
    sourceNames.some(
      (name) =>
        !(name in backup.tables) ||
        inspectFamilyQuestHeader(
          name,
          sourceHeaders[name] as readonly string[],
          backup.tables[name]?.[0],
        ) !== null,
    )
  ) {
    throw new DomainValidationError(
      'Family Quest migration backup tables are invalid.',
      { field: 'backup.tables' },
    );
  }
  const metadata = await options.transport.getSpreadsheet(
    options.spreadsheetId,
  );
  const titles = metadata.sheets.map((sheet) => sheet.properties.title);
  const missingSource = sourceNames.filter((name) => !titles.includes(name));
  if (missingSource.length > 0) {
    await options.transport.batchUpdateSpreadsheet(
      options.spreadsheetId,
      missingSource.map((title) => ({
        addSheet: { properties: { title } },
      })),
    );
  }
  const currentTitles = [...new Set([...titles, ...missingSource])];
  const currentRaw = await readRawTables(
    options.transport,
    options.spreadsheetId,
    currentTitles,
  );
  const dimensions = currentDimensions(currentRaw);
  const sourceSet = new Set(sourceNames);
  const updates = currentTitles
    .map((name) => {
      const current = dimensions[name] ?? { rows: 0, columns: 0 };
      if (sourceSet.has(name)) {
        const rows = backup.tables[name] as string[][];
        return {
          range: `${name}!A1`,
          majorDimension: 'ROWS' as const,
          values: padForWrite(
            rows,
            Math.max(current.rows, rows.length),
            Math.max(current.columns, rows[0]?.length ?? 0),
          ),
        };
      }
      if (current.rows === 0) {
        return null;
      }
      const width = Math.max(current.columns, 1);
      return {
        range: `${name}!A1`,
        majorDimension: 'ROWS' as const,
        values: new Array<string[]>(current.rows)
          .fill([])
          .map(() => new Array<string>(width).fill('')),
      };
    })
    .filter((update): update is NonNullable<typeof update> => update !== null);
  if (updates.length > 0) {
    await options.transport.batchUpdateValues(
      options.spreadsheetId,
      updates,
      'RAW',
    );
  }
  const readback = await readRawTables(
    options.transport,
    options.spreadsheetId,
    [...currentTitles],
  );
  const normalizedReadback = normalizeSourceReadbackTables(
    backup.sourceLayout,
    readback,
  );
  for (const name of sourceNames) {
    const sourceRows = backup.tables[name] as string[][];
    if (
      JSON.stringify(normalizedReadback[name]) !== JSON.stringify(sourceRows)
    ) {
      throw new DomainValidationError(
        `Family Quest migration rollback readback validation failed for ${name}.`,
        { field: `backup.tables.${name}` },
      );
    }
  }
}

export async function rollbackFamilyQuestMigration(
  options: FamilyQuestMigrationApplyOptions,
  backup: FamilyQuestMigrationBackup,
): Promise<void> {
  if (options.serializer === undefined) {
    throw new AuthorizationError(
      'Family Quest migration rollback requires an explicit single-writer serializer.',
    );
  }
  await options.serializer.runExclusive(() => rollbackLocked(options, backup));
}

export async function migrateFamilyQuestToV2(
  options: FamilyQuestMigrationApplyOptions,
): Promise<FamilyQuestMigrationResult> {
  if (options.serializer === undefined) {
    throw new AuthorizationError(
      'Family Quest migration requires an explicit single-writer serializer.',
    );
  }
  return options.serializer.runExclusive(async () => {
    const clock = options.clock ?? createDeterministicClock();
    const detection = await detectFamilyQuestSchemaLayout(
      options.transport,
      options.spreadsheetId,
    );
    if (detection.layout === 'target-v2') {
      const validated = await validateFamilyQuestV2Schema(
        options.transport,
        options.spreadsheetId,
      );
      const readback = await readTargetReadback(
        options.transport,
        options.spreadsheetId,
        FAMILY_QUEST_V2_SHEET_NAMES,
      );
      return {
        migrated: false,
        schemaVersion: 2,
        fromLayout: 'target-v2',
        fromSchemaVersion: validated.schemaVersion,
        backup: null,
        readbackChecksumSha256: targetTablesChecksum(
          readback as Record<FamilyQuestV2SheetName, string[][]>,
        ),
        notices: [],
      };
    }
    const built = await buildMigrationPlan(options);
    if (built.plan.unresolved.length > 0) {
      throw new DomainValidationError(
        `Family Quest migration has ${built.plan.unresolved.length} unresolved legacy row(s); no changes were made.`,
        { field: 'migration.unresolved' },
      );
    }
    const backup = createMigrationBackup(built, clock);
    try {
      const metadata = await options.transport.getSpreadsheet(
        options.spreadsheetId,
      );
      const existingTitles = metadata.sheets.map(
        (sheet) => sheet.properties.title,
      );
      const existingTitleSet = new Set(existingTitles);
      const missingTabs = FAMILY_QUEST_V2_SHEET_NAMES.filter(
        (name) => !existingTitleSet.has(name),
      );
      if (missingTabs.length > 0) {
        await options.transport.batchUpdateSpreadsheet(
          options.spreadsheetId,
          missingTabs.map((title) => ({
            addSheet: { properties: { title } },
          })),
        );
      }
      const existingTargetNames = FAMILY_QUEST_V2_SHEET_NAMES.filter((name) =>
        existingTitleSet.has(name),
      );
      const currentRaw = await readRawTables(
        options.transport,
        options.spreadsheetId,
        existingTargetNames,
      );
      const dimensions = currentDimensions(currentRaw);
      const dataTabNames = FAMILY_QUEST_V2_SHEET_NAMES.filter(
        (name) => name !== 'Meta',
      );
      const dataUpdates = dataTabNames.map((name) => {
        const plannedRows = built.plan.tables[name];
        const current = dimensions[name] ?? { rows: 0, columns: 0 };
        return {
          range: `${name}!A1`,
          majorDimension: 'ROWS' as const,
          values: padForWrite(
            plannedRows,
            Math.max(current.rows, plannedRows.length),
            Math.max(current.columns, plannedRows[0]?.length ?? 0),
          ),
        };
      });
      await options.transport.batchUpdateValues(
        options.spreadsheetId,
        dataUpdates,
        'RAW',
      );
      const dataReadback = await readTargetReadback(
        options.transport,
        options.spreadsheetId,
        dataTabNames,
      );
      for (const name of dataTabNames) {
        if (
          JSON.stringify(dataReadback[name]) !==
          JSON.stringify(built.plan.tables[name])
        ) {
          throw new DomainValidationError(
            `Family Quest migration data readback validation failed for ${name}.`,
            { field: `migration.tables.${name}` },
          );
        }
      }
      const metaRows = built.plan.tables.Meta;
      const currentMeta = dimensions['Meta'] ?? { rows: 0, columns: 0 };
      await options.transport.batchUpdateValues(
        options.spreadsheetId,
        [
          {
            range: 'Meta!A1',
            majorDimension: 'ROWS',
            values: padForWrite(
              metaRows,
              Math.max(currentMeta.rows, metaRows.length),
              Math.max(currentMeta.columns, metaRows[0]?.length ?? 0),
            ),
          },
        ],
        'RAW',
      );
      const readback = await readTargetReadback(
        options.transport,
        options.spreadsheetId,
        FAMILY_QUEST_V2_SHEET_NAMES,
      );
      for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
        if (
          JSON.stringify(readback[name]) !==
          JSON.stringify(built.plan.tables[name])
        ) {
          throw new DomainValidationError(
            `Family Quest migration readback validation failed for ${name}.`,
            { field: `migration.tables.${name}` },
          );
        }
      }
      await validateFamilyQuestV2Schema(
        options.transport,
        options.spreadsheetId,
      );
      const readbackChecksum = targetTablesChecksum(
        readback as Record<FamilyQuestV2SheetName, string[][]>,
      );
      if (readbackChecksum !== built.plan.checksumSha256) {
        throw new DomainValidationError(
          'Family Quest migration readback checksum does not match the plan.',
          { field: 'migration.checksumSha256' },
        );
      }
      return {
        migrated: true,
        schemaVersion: 2,
        fromLayout: built.plan.sourceLayout,
        fromSchemaVersion: built.plan.sourceSchemaVersion,
        backup,
        readbackChecksumSha256: readbackChecksum,
        notices: built.plan.notices,
      };
    } catch (error) {
      try {
        await rollbackLocked(options, backup);
      } catch {
        throw new DomainValidationError(
          'Family Quest migration failed and rollback could not be verified.',
          { field: 'migration.rollback' },
        );
      }
      throw error;
    }
  });
}
