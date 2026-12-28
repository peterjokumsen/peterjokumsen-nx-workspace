import {
  AuthorizationError,
  DomainValidationError,
  createDeterministicClock,
  parseIsoDateTime,
  type Clock,
  type IsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import type {
  FamilyQuestMigrationBackup,
  FamilyQuestMigrationBackupStore,
  FamilyQuestMigrationEnvironment,
  FamilyQuestMigrationPhase,
  FamilyQuestMigrationSourceLayout,
  FamilyQuestMigrationState,
  FamilyQuestMigrationStateStore,
} from './migration-storage';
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
  validateFamilyQuestV2RelationshipIntegrity,
  validateFamilyQuestV2Schema,
  validateFamilyQuestV2Table,
  type FamilyQuestSchemaDetectionReport,
} from './schema-v2-validation';
import type { WriteSerializer } from './serializer';
import type { GoogleSheetsTransport, SheetCellValue } from './transport';

export type {
  FamilyQuestMigrationBackup,
  FamilyQuestMigrationBackupStore,
  FamilyQuestMigrationEnvironment,
  FamilyQuestMigrationPhase,
  FamilyQuestMigrationSourceLayout,
  FamilyQuestMigrationState,
  FamilyQuestMigrationStateStore,
} from './migration-storage';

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

export interface FamilyQuestMigrationPlan {
  readonly sourceLayout: FamilyQuestMigrationSourceLayout;
  readonly sourceSchemaVersion: number | null;
  readonly targetSchemaVersion: 2;
  readonly tables: Readonly<Record<FamilyQuestV2SheetName, SheetCellValue[][]>>;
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

export interface FamilyQuestMigrationPlanOptions {
  readonly transport: GoogleSheetsTransport;
  readonly spreadsheetId: string;
  readonly clock?: Clock;
}

export interface FamilyQuestMigrationStorageOptions {
  readonly environment: FamilyQuestMigrationEnvironment;
  readonly backupStore: FamilyQuestMigrationBackupStore;
  readonly stateStore: FamilyQuestMigrationStateStore;
}

export interface FamilyQuestMigrationOptions
  extends FamilyQuestMigrationPlanOptions,
    FamilyQuestMigrationStorageOptions {}

export interface FamilyQuestMigrationApplyOptions
  extends FamilyQuestMigrationOptions {
  readonly serializer?: WriteSerializer;
}

function isPopulatedCell(cell: SheetCellValue | undefined): boolean {
  return cell !== undefined && cell !== null && cell !== '';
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

function targetTablesWithHeaders(): Record<
  FamilyQuestV2SheetName,
  SheetCellValue[][]
> {
  const tables = {} as Record<FamilyQuestV2SheetName, SheetCellValue[][]>;
  for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
    tables[name] = [[...FAMILY_QUEST_V2_SHEET_HEADERS[name]]];
  }
  return tables;
}

function targetTablesChecksum(
  tables: Readonly<Record<FamilyQuestV2SheetName, SheetCellValue[][]>>,
): string {
  return sha256Hex(
    JSON.stringify(
      FAMILY_QUEST_V2_SHEET_NAMES.map((name) => [name, tables[name]]),
    ),
  );
}

function backupChecksum(
  backup: Omit<FamilyQuestMigrationBackup, 'checksumSha256' | 'backupId'>,
): string {
  const names = Object.keys(backup.tables).sort((left, right) =>
    left.localeCompare(right),
  );
  return sha256Hex(
    JSON.stringify({
      environment: backup.environment,
      spreadsheetId: backup.spreadsheetId,
      sourceLayout: backup.sourceLayout,
      sourceSchemaVersion: backup.sourceSchemaVersion,
      exportedAt: backup.exportedAt,
      tables: names.map((name) => [name, backup.tables[name]]),
    }),
  );
}

function backupIdFor(
  environment: FamilyQuestMigrationEnvironment,
  spreadsheetId: string,
  checksumSha256: string,
): string {
  return `migration-backup-${sha256Hex(
    JSON.stringify({ environment, spreadsheetId, checksumSha256 }),
  ).slice(0, 40)}`;
}

async function readRawTables(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
  names: readonly string[],
): Promise<Record<string, SheetCellValue[][]>> {
  const result: Record<string, SheetCellValue[][]> = {};
  for (const name of names) {
    result[name] = [];
  }
  if (names.length === 0) {
    return result;
  }
  const valueRanges = await transport.batchGetValues(
    spreadsheetId,
    names.map((name) => name),
  );
  valueRanges.forEach((range, index) => {
    const name = names[index] ?? (range.range.split('!')[0] as string);
    result[name] = (range.values ?? []).map((row) => [...row]);
  });
  return result;
}

interface SourceRowEntry {
  readonly row: SheetCellValue[];
  readonly rowNumber: number;
}

function normalizeSourceTables(
  layout: FamilyQuestMigrationSourceLayout,
  rawTables: Readonly<Record<string, SheetCellValue[][]>>,
  issues: FamilyQuestMigrationIssue[],
): {
  readonly tables: Record<string, SheetCellValue[][]>;
  readonly rows: Record<string, SourceRowEntry[]>;
} {
  const headersByTab = sourceLayoutHeaders(layout);
  const tables: Record<string, SheetCellValue[][]> = {};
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
    const header: SheetCellValue[] = [...expectedHeaders];
    const dataRows: SheetCellValue[][] = [];
    const entries: SourceRowEntry[] = [];
    for (let index = 1; index < rawRows.length; index += 1) {
      const rawRow = rawRows[index] as SheetCellValue[];
      if (rawRow.every((cell) => cell === '')) {
        continue;
      }
      const rowNumber = index + 1;
      if (
        rawRow.length > width &&
        rawRow.slice(width).some((cell) => isPopulatedCell(cell))
      ) {
        issues.push({
          tab: name,
          rowNumber,
          code: 'source-row-extra-columns',
        });
      }
      const row: SheetCellValue[] = [
        ...rawRow.slice(0, width),
        ...new Array<SheetCellValue>(Math.max(0, width - rawRow.length)).fill(
          '',
        ),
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
  row: readonly SheetCellValue[],
): (name: string) => SheetCellValue {
  const indexes = new Map(headers.map((header, index) => [header, index]));
  return (name: string) => {
    const index = indexes.get(name);
    return index === undefined ? '' : (row[index] ?? '');
  };
}

function mapByHeader(
  sourceHeaders: readonly string[],
  targetHeaders: readonly string[],
  row: readonly SheetCellValue[],
): SheetCellValue[] {
  const get = getterFor(sourceHeaders, row);
  return targetHeaders.map((header) => get(header));
}

function normalizeJsonCell(value: SheetCellValue): SheetCellValue {
  if (value === '' || typeof value !== 'string') {
    return value;
  }
  try {
    return JSON.stringify(JSON.parse(value) as unknown);
  } catch {
    return value;
  }
}

function normalizeJsonColumns(
  row: readonly SheetCellValue[],
  headers: readonly string[],
  columns: readonly string[],
): SheetCellValue[] {
  return row.map((value, index) =>
    columns.includes(headers[index] as string)
      ? normalizeJsonCell(value)
      : value,
  );
}

function setDefaultRevision(
  row: readonly SheetCellValue[],
  headers: readonly string[],
  rowNumber: number,
  tab: FamilyQuestV2SheetName,
  notices: FamilyQuestMigrationNotice[],
): SheetCellValue[] {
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
  row: readonly SheetCellValue[],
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
  readonly sourceTables: Readonly<Record<string, SheetCellValue[][]>>;
  readonly detection: FamilyQuestSchemaDetectionReport;
}

function collectSourceMetaValues(
  layout: FamilyQuestMigrationSourceLayout,
  sourceTables: Readonly<Record<string, SheetCellValue[][]>>,
  issues: FamilyQuestMigrationIssue[],
): Map<string, string> {
  const values = new Map<string, string>();
  if (layout !== 'repository-v1') {
    return values;
  }
  const duplicate = new Set<string>();
  for (const row of (sourceTables['Meta'] ?? []).slice(1)) {
    const rawKey = row[0] ?? '';
    const rawValue = row[1] ?? '';
    if (rawKey === '') {
      continue;
    }
    if (typeof rawKey !== 'string' || typeof rawValue !== 'string') {
      issues.push({
        tab: 'Meta',
        rowNumber: null,
        code: 'invalid-meta-value',
      });
      continue;
    }
    const key = rawKey;
    const value = rawValue;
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
  sourceTables: Readonly<Record<string, SheetCellValue[][]>>,
  clock: Clock,
  issues: FamilyQuestMigrationIssue[],
): SheetCellValue[][] {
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
  mapped: SheetCellValue[],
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
  row: readonly SheetCellValue[],
): SheetCellValue[] {
  const get = getterFor(headers, row);
  return FAMILY_QUEST_V2_SHEET_HEADERS.QuestProgress.map((header) => {
    const source = V1_QUEST_PROGRESS_FIELDS[header];
    return source === undefined ? '' : get(source);
  });
}

function mapV1RevisionRow(
  headers: readonly string[],
  row: readonly SheetCellValue[],
): SheetCellValue[] {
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
  row: readonly SheetCellValue[],
): SheetCellValue[] {
  const get = getterFor(headers, row);
  return FAMILY_QUEST_V2_SHEET_HEADERS.Invitations.map((header) => {
    const source = V1_INVITATION_FIELDS[header];
    return source === undefined ? '' : get(source);
  });
}

function mapV1AssetRow(
  headers: readonly string[],
  row: readonly SheetCellValue[],
): SheetCellValue[] {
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
  row: readonly SheetCellValue[],
  rowNumber: number,
  notices: FamilyQuestMigrationNotice[],
): SheetCellValue[] {
  const get = getterFor(headers, row);
  const rawFingerprint = get('fingerprint');
  let fingerprint: string;
  if (
    typeof rawFingerprint === 'string' &&
    /^[a-fA-F0-9]{64}$/.test(rawFingerprint)
  ) {
    fingerprint = rawFingerprint;
  } else {
    fingerprint = sha256Hex(
      typeof rawFingerprint === 'string'
        ? rawFingerprint
        : JSON.stringify(rawFingerprint),
    );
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
    row: readonly SheetCellValue[],
    rowNumber: number,
  ) => SheetCellValue[],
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
  for (const sourceTab of Object.keys(sourceHeaders)) {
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
    transform?: (
      mapped: SheetCellValue[],
      rowNumber: number,
    ) => SheetCellValue[],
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
  targetTables: Record<FamilyQuestV2SheetName, SheetCellValue[][]>,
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
  targetTables: Record<FamilyQuestV2SheetName, SheetCellValue[][]>,
  issues: FamilyQuestMigrationIssue[],
): void {
  if (issues.length > 0) {
    return;
  }
  try {
    validateFamilyQuestV2RelationshipIntegrity(targetTables);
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
  targetTables: Record<FamilyQuestV2SheetName, SheetCellValue[][]>,
  issues: FamilyQuestMigrationIssue[],
): AddMappedRow {
  return (tab, mapped, rowNumber) => {
    const expectedWidth = FAMILY_QUEST_V2_SHEET_HEADERS[tab].length;
    const normalized: SheetCellValue[] = [
      ...mapped.slice(0, expectedWidth),
      ...new Array<SheetCellValue>(
        Math.max(0, expectedWidth - mapped.length),
      ).fill(''),
    ];
    targetTables[tab].push(normalized);
    validateMappedRow(tab, normalized, rowNumber, issues);
  };
}

function sourceRowsFromTables(
  layout: FamilyQuestMigrationSourceLayout,
  sourceTables: Readonly<Record<string, SheetCellValue[][]>>,
): Record<string, SourceRowEntry[]> {
  const rows: Record<string, SourceRowEntry[]> = {};
  for (const name of Object.keys(sourceLayoutHeaders(layout))) {
    const table = sourceTables[name] ?? [];
    rows[name] = table
      .slice(1)
      .map((row, index) => ({
        row: [...row],
        rowNumber: index + 2,
      }))
      .filter((entry) => entry.row.some((cell) => cell !== ''));
  }
  return rows;
}

function buildTargetTables(
  layout: FamilyQuestMigrationSourceLayout,
  sourceTables: Readonly<Record<string, SheetCellValue[][]>>,
  clock: Clock,
  issues: FamilyQuestMigrationIssue[],
): {
  readonly tables: Record<FamilyQuestV2SheetName, SheetCellValue[][]>;
  readonly notices: FamilyQuestMigrationNotice[];
} {
  const notices: FamilyQuestMigrationNotice[] = [];
  const targetTables = targetTablesWithHeaders();
  const source = {
    rows: sourceRowsFromTables(layout, sourceTables),
  };
  const sourceHeaders = sourceLayoutHeaders(layout);
  const addRow = createRowAdder(targetTables, issues);
  if (layout === 'legacy-live-17-tab') {
    addLegacyRows(source, sourceHeaders, addRow);
  } else {
    addV1Rows(source, sourceHeaders, addRow, notices);
  }
  targetTables.Meta = buildMetaRows(layout, sourceTables, clock, issues);
  validatePlanMeta(targetTables, issues);
  validatePlanTables(targetTables, issues);
  return { tables: targetTables, notices };
}

async function buildMigrationPlan(
  options: FamilyQuestMigrationPlanOptions,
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
  appendDetectionIssues(detection, issues);
  const rawTables = await readRawTables(
    options.transport,
    options.spreadsheetId,
    sourceLayoutNames(layout),
  );
  const source = normalizeSourceTables(layout, rawTables, issues);
  const builtTarget = buildTargetTables(layout, source.tables, clock, issues);
  return {
    plan: {
      sourceLayout: layout,
      sourceSchemaVersion: detection.schemaVersion,
      targetSchemaVersion: 2,
      tables: builtTarget.tables,
      checksumSha256: targetTablesChecksum(builtTarget.tables),
      unresolved: issues,
      notices: builtTarget.notices,
    },
    sourceTables: source.tables,
    detection,
  };
}

export async function planFamilyQuestMigration(
  options: FamilyQuestMigrationPlanOptions,
): Promise<FamilyQuestMigrationPlan> {
  return (await buildMigrationPlan(options)).plan;
}

function createMigrationBackup(
  built: BuiltPlan,
  environment: FamilyQuestMigrationEnvironment,
  spreadsheetId: string,
  exportedAt: IsoDateTime,
): FamilyQuestMigrationBackup {
  const base: Omit<FamilyQuestMigrationBackup, 'checksumSha256' | 'backupId'> =
    {
      environment,
      spreadsheetId,
      sourceLayout: built.plan.sourceLayout,
      sourceSchemaVersion: built.plan.sourceSchemaVersion,
      exportedAt,
      tables: built.sourceTables,
    };
  const checksumSha256 = backupChecksum(base);
  return {
    ...base,
    backupId: backupIdFor(environment, spreadsheetId, checksumSha256),
    checksumSha256,
  };
}

function isSupportedBackupCell(cell: unknown): cell is SheetCellValue {
  return (
    typeof cell === 'string' ||
    typeof cell === 'boolean' ||
    (typeof cell === 'number' && Number.isFinite(cell))
  );
}

function validateMigrationBackup(
  value: unknown,
  expected?: {
    readonly environment: FamilyQuestMigrationEnvironment;
    readonly spreadsheetId: string;
    readonly backupId?: string;
  },
): FamilyQuestMigrationBackup {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DomainValidationError(
      'Family Quest migration backup is malformed.',
      { field: 'backup' },
    );
  }
  const record = value as Record<string, unknown>;
  if (
    record['environment'] !== 'staging' &&
    record['environment'] !== 'production'
  ) {
    throw new DomainValidationError(
      'Family Quest migration backup environment is invalid.',
      { field: 'backup.environment' },
    );
  }
  if (
    typeof record['spreadsheetId'] !== 'string' ||
    record['spreadsheetId'].trim() === ''
  ) {
    throw new DomainValidationError(
      'Family Quest migration backup spreadsheet binding is invalid.',
      { field: 'backup.spreadsheetId' },
    );
  }
  if (
    record['sourceLayout'] !== 'legacy-live-17-tab' &&
    record['sourceLayout'] !== 'repository-v1'
  ) {
    throw new DomainValidationError(
      'Unsupported Family Quest migration backup layout.',
      { field: 'backup.sourceLayout' },
    );
  }
  if (
    record['sourceSchemaVersion'] !== null &&
    record['sourceSchemaVersion'] !== 1
  ) {
    throw new DomainValidationError(
      'Unsupported Family Quest migration backup schema version.',
      { field: 'backup.sourceSchemaVersion' },
    );
  }
  const exportedAt = parseIsoDateTime(
    record['exportedAt'],
    'backup.exportedAt',
  );
  if (
    typeof record['tables'] !== 'object' ||
    record['tables'] === null ||
    Array.isArray(record['tables'])
  ) {
    throw new DomainValidationError(
      'Family Quest migration backup tables are invalid.',
      { field: 'backup.tables' },
    );
  }
  const sourceLayout = record[
    'sourceLayout'
  ] as FamilyQuestMigrationSourceLayout;
  const tables = record['tables'] as Record<string, unknown>;
  const checksumSha256 = record['checksumSha256'];
  if (typeof checksumSha256 !== 'string') {
    throw new DomainValidationError(
      'Family Quest migration backup checksum is invalid.',
      { field: 'backup.checksumSha256' },
    );
  }
  const backupForChecksum: Omit<
    FamilyQuestMigrationBackup,
    'checksumSha256' | 'backupId'
  > = {
    environment: record['environment'] as FamilyQuestMigrationEnvironment,
    spreadsheetId: record['spreadsheetId'] as string,
    sourceLayout,
    sourceSchemaVersion: record['sourceSchemaVersion'] as number | null,
    exportedAt,
    tables: tables as Readonly<
      Record<string, readonly (readonly SheetCellValue[])[]>
    >,
  };
  if (backupChecksum(backupForChecksum) !== checksumSha256) {
    throw new DomainValidationError(
      'Family Quest migration backup checksum does not match its tables.',
      { field: 'backup.checksumSha256' },
    );
  }
  const expectedBackupId = backupIdFor(
    backupForChecksum.environment,
    backupForChecksum.spreadsheetId,
    checksumSha256,
  );
  if (
    record['backupId'] !== expectedBackupId ||
    (expected?.backupId !== undefined && expected.backupId !== expectedBackupId)
  ) {
    throw new DomainValidationError(
      'Family Quest migration backup identifier is invalid.',
      { field: 'backup.backupId' },
    );
  }
  if (
    expected !== undefined &&
    (backupForChecksum.environment !== expected.environment ||
      backupForChecksum.spreadsheetId !== expected.spreadsheetId)
  ) {
    throw new DomainValidationError(
      'Family Quest migration backup is bound to a different environment or spreadsheet.',
      { field: 'backup.spreadsheetId' },
    );
  }
  const sourceNames = sourceLayoutNames(sourceLayout);
  const sourceHeaders = sourceLayoutHeaders(sourceLayout);
  if (
    Object.keys(tables).length !== sourceNames.length ||
    sourceNames.some((name) => !(name in tables))
  ) {
    throw new DomainValidationError(
      'Family Quest migration backup tables do not match the source layout.',
      { field: 'backup.tables' },
    );
  }
  for (const name of sourceNames) {
    const rows = tables[name];
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new DomainValidationError(
        `Family Quest migration backup table ${name} is invalid.`,
        { field: `backup.tables.${name}` },
      );
    }
    const expectedHeaders = sourceHeaders[name] as readonly string[];
    const headerRow = rows[0];
    if (
      !Array.isArray(headerRow) ||
      headerRow.some((cell) => !isSupportedBackupCell(cell)) ||
      inspectFamilyQuestHeader(name, expectedHeaders, headerRow) !== null
    ) {
      throw new DomainValidationError(
        `Family Quest migration backup table ${name} has invalid headers.`,
        { field: `backup.tables.${name}` },
      );
    }
    for (const row of rows) {
      if (
        !Array.isArray(row) ||
        row.length !== expectedHeaders.length ||
        row.some((cell) => !isSupportedBackupCell(cell))
      ) {
        throw new DomainValidationError(
          `Family Quest migration backup table ${name} has invalid rows.`,
          { field: `backup.tables.${name}` },
        );
      }
    }
  }
  return value as FamilyQuestMigrationBackup;
}

function buildPlannedTablesFromBackup(backup: FamilyQuestMigrationBackup): {
  readonly tables: Record<FamilyQuestV2SheetName, SheetCellValue[][]>;
  readonly notices: readonly FamilyQuestMigrationNotice[];
  readonly checksumSha256: string;
} {
  const issues: FamilyQuestMigrationIssue[] = [];
  const clock: Clock = { now: () => backup.exportedAt };
  const built = buildTargetTables(
    backup.sourceLayout,
    backup.tables as Readonly<Record<string, SheetCellValue[][]>>,
    clock,
    issues,
  );
  if (issues.length > 0) {
    throw new DomainValidationError(
      'Family Quest migration backup cannot be mapped safely.',
      { field: 'backup.tables' },
    );
  }
  return {
    tables: built.tables,
    notices: built.notices,
    checksumSha256: targetTablesChecksum(built.tables),
  };
}

function normalizeReadbackTable(
  expectedWidth: number,
  rows: readonly (readonly SheetCellValue[])[],
): SheetCellValue[][] {
  if (rows.length === 0) {
    return [];
  }
  const headerRow = rows[0] ?? [];
  const normalizedRows: SheetCellValue[][] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const rawRow = rows[index] as readonly SheetCellValue[];
    if (rawRow.every((cell) => cell === '')) {
      continue;
    }
    if (
      rawRow.length > expectedWidth &&
      rawRow.slice(expectedWidth).some((cell) => isPopulatedCell(cell))
    ) {
      throw new DomainValidationError(
        'Family Quest sheet has extra populated columns.',
        { field: 'sheet.row' },
      );
    }
    normalizedRows.push([
      ...rawRow.slice(0, expectedWidth),
      ...new Array<SheetCellValue>(
        Math.max(0, expectedWidth - rawRow.length),
      ).fill(''),
    ]);
  }
  if (headerRow.length === 0 && normalizedRows.length === 0) {
    return [];
  }
  return normalizedRows;
}

function normalizeReadbackTables(
  tables: Readonly<Partial<Record<FamilyQuestV2SheetName, SheetCellValue[][]>>>,
): Record<FamilyQuestV2SheetName, SheetCellValue[][]> {
  const result = {} as Record<FamilyQuestV2SheetName, SheetCellValue[][]>;
  for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
    result[name] = normalizeReadbackTable(
      FAMILY_QUEST_V2_SHEET_HEADERS[name as FamilyQuestV2SheetName].length,
      tables[name] ?? [],
    );
  }
  return result;
}

async function readTargetReadback(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
  names: readonly FamilyQuestV2SheetName[],
): Promise<Record<string, SheetCellValue[][]>> {
  const raw = await readRawTables(transport, spreadsheetId, names);
  return normalizeReadbackTables(raw);
}

function padForWrite(
  rows: readonly (readonly SheetCellValue[])[],
  minimumRows: number,
  minimumColumns: number,
): SheetCellValue[][] {
  const width = Math.max(minimumColumns, ...rows.map((row) => row.length));
  const paddedRows = rows.map((row) => [
    ...row,
    ...new Array<SheetCellValue>(Math.max(0, width - row.length)).fill(''),
  ]);
  const blankRow = new Array<SheetCellValue>(width).fill('');
  while (paddedRows.length < minimumRows) {
    paddedRows.push([...blankRow]);
  }
  return paddedRows;
}

function currentDimensions(
  rawTables: Readonly<Record<string, SheetCellValue[][]>>,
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

function matchesExpectedTable(
  actualRows: readonly (readonly SheetCellValue[])[],
  expectedRows: readonly (readonly SheetCellValue[])[],
  expectedWidth: number,
): boolean {
  if (actualRows.length !== expectedRows.length) {
    return false;
  }
  for (let rowIndex = 0; rowIndex < expectedRows.length; rowIndex += 1) {
    const actual = actualRows[rowIndex] as readonly SheetCellValue[];
    const expected = expectedRows[rowIndex] as readonly SheetCellValue[];
    if (
      actual.length > expectedWidth &&
      actual.slice(expectedWidth).some((cell) => isPopulatedCell(cell))
    ) {
      return false;
    }
    for (let column = 0; column < expectedWidth; column += 1) {
      const actualCell = column < actual.length ? (actual[column] ?? '') : '';
      const expectedCell =
        column < expected.length ? (expected[column] ?? '') : '';
      if (actualCell !== expectedCell) {
        return false;
      }
    }
  }
  return true;
}

interface SheetProperties {
  readonly sheetId: number;
  readonly title: string;
}

async function readSheetProperties(options: {
  readonly transport: GoogleSheetsTransport;
  readonly spreadsheetId: string;
}): Promise<readonly SheetProperties[]> {
  const metadata = await options.transport.getSpreadsheet(
    options.spreadsheetId,
  );
  if (metadata.spreadsheetId !== options.spreadsheetId) {
    throw new DomainValidationError(
      'Family Quest spreadsheet identity does not match configuration.',
      { field: 'migration.spreadsheetId' },
    );
  }
  return metadata.sheets.map((sheet) => ({
    sheetId: sheet.properties.sheetId,
    title: sheet.properties.title,
  }));
}

function assertMigrationStorageOptions(options: {
  readonly environment?: unknown;
  readonly spreadsheetId?: unknown;
  readonly backupStore?: unknown;
  readonly stateStore?: unknown;
  readonly transport?: GoogleSheetsTransport;
}): void {
  if (
    options.environment !== 'staging' &&
    options.environment !== 'production'
  ) {
    throw new DomainValidationError(
      'Family Quest migration environment must be staging or production.',
      { field: 'migration.environment' },
    );
  }
  if (
    typeof options.spreadsheetId !== 'string' ||
    options.spreadsheetId.trim() === ''
  ) {
    throw new DomainValidationError(
      'Family Quest migration requires a spreadsheet identifier.',
      { field: 'migration.spreadsheetId' },
    );
  }
  const backupStore = options.backupStore as
    | Partial<FamilyQuestMigrationBackupStore>
    | undefined;
  if (
    backupStore === undefined ||
    typeof backupStore.save !== 'function' ||
    typeof backupStore.load !== 'function'
  ) {
    throw new DomainValidationError(
      'Family Quest migration requires a durable backup store.',
      { field: 'migration.backupStore' },
    );
  }
  const stateStore = options.stateStore as
    | Partial<FamilyQuestMigrationStateStore>
    | undefined;
  if (
    stateStore === undefined ||
    typeof stateStore.load !== 'function' ||
    typeof stateStore.save !== 'function' ||
    typeof stateStore.clear !== 'function'
  ) {
    throw new DomainValidationError(
      'Family Quest migration requires a durable state store.',
      { field: 'migration.stateStore' },
    );
  }
  const transportEnvironment = (
    options.transport as { readonly environment?: unknown } | undefined
  )?.environment;
  if (
    transportEnvironment !== undefined &&
    transportEnvironment !== options.environment
  ) {
    throw new DomainValidationError(
      'Family Quest migration environment does not match the transport.',
      { field: 'migration.environment' },
    );
  }
}

function deriveIntroducedTabs(
  layout: FamilyQuestMigrationSourceLayout,
): readonly string[] {
  const sourceNames = new Set(sourceLayoutNames(layout));
  return FAMILY_QUEST_V2_SHEET_NAMES.filter((name) => !sourceNames.has(name));
}

async function rollbackLocked(
  options: FamilyQuestMigrationPlanOptions,
  backup: FamilyQuestMigrationBackup,
): Promise<void> {
  const sourceNames = sourceLayoutNames(backup.sourceLayout);
  const sourceHeaders = sourceLayoutHeaders(backup.sourceLayout);
  const introducedTabs = deriveIntroducedTabs(backup.sourceLayout);
  const introducedSet = new Set(introducedTabs);
  const sourceSet = new Set(sourceNames);
  const planned = buildPlannedTablesFromBackup(backup).tables as Readonly<
    Record<string, readonly (readonly SheetCellValue[])[]>
  >;
  const properties = await readSheetProperties(options);
  const titles = properties.map((sheet) => sheet.title);
  const neededTitles = titles.filter(
    (title) => sourceSet.has(title) || introducedSet.has(title),
  );
  const currentRaw = await readRawTables(
    options.transport,
    options.spreadsheetId,
    neededTitles,
  );
  for (const name of sourceNames) {
    if (!titles.includes(name)) {
      continue;
    }
    const backupRows = backup.tables[
      name
    ] as readonly (readonly SheetCellValue[])[];
    const sourceWidth = (sourceHeaders[name] as readonly string[]).length;
    const currentRows = currentRaw[name] ?? [];
    if (
      !matchesExpectedTable(currentRows, backupRows, sourceWidth) &&
      !matchesExpectedTable(
        currentRows,
        planned[name],
        FAMILY_QUEST_V2_SHEET_HEADERS[name as FamilyQuestV2SheetName].length,
      )
    ) {
      throw new DomainValidationError(
        `Family Quest rollback conflict on sheet ${name}: subsequent changes were detected.`,
        { field: `migration.rollback.${name}` },
      );
    }
  }
  for (const name of introducedTabs) {
    if (!titles.includes(name)) {
      continue;
    }
    const currentRows = currentRaw[name] ?? [];
    if (
      currentRows.length > 0 &&
      !matchesExpectedTable(
        currentRows,
        planned[name],
        FAMILY_QUEST_V2_SHEET_HEADERS[name as FamilyQuestV2SheetName].length,
      )
    ) {
      throw new DomainValidationError(
        `Family Quest rollback conflict on sheet ${name}: subsequent changes were detected.`,
        { field: `migration.rollback.${name}` },
      );
    }
  }
  const missingSource = sourceNames.filter((name) => !titles.includes(name));
  if (missingSource.length > 0) {
    await options.transport.batchUpdateSpreadsheet(
      options.spreadsheetId,
      missingSource.map((title) => ({
        addSheet: { properties: { title } },
      })),
    );
  }
  const updates: {
    range: string;
    majorDimension: 'ROWS';
    values: SheetCellValue[][];
  }[] = [];
  for (const name of sourceNames) {
    const backupRows = backup.tables[name] as SheetCellValue[][];
    const sourceWidth = (sourceHeaders[name] as readonly string[]).length;
    const present = titles.includes(name);
    const currentRows = present ? (currentRaw[name] ?? []) : [];
    if (present && matchesExpectedTable(currentRows, backupRows, sourceWidth)) {
      continue;
    }
    const dimensions = currentDimensions({ current: currentRows })[
      'current'
    ] ?? {
      rows: 0,
      columns: 0,
    };
    const targetRows = Math.max(dimensions.rows, backupRows.length);
    const targetColumns = Math.max(
      dimensions.columns,
      sourceWidth,
      ...backupRows.map((row) => row.length),
    );
    updates.push({
      range: `${name}!A1`,
      majorDimension: 'ROWS',
      values: padForWrite(backupRows, targetRows, targetColumns),
    });
  }
  if (updates.length > 0) {
    await options.transport.batchUpdateValues(
      options.spreadsheetId,
      updates,
      'RAW',
    );
  }
  const deleteRequests = properties
    .filter((sheet) => introducedSet.has(sheet.title))
    .map((sheet) => ({ deleteSheet: { sheetId: sheet.sheetId } }));
  if (deleteRequests.length > 0) {
    await options.transport.batchUpdateSpreadsheet(
      options.spreadsheetId,
      deleteRequests,
    );
  }
  const readback = await readRawTables(
    options.transport,
    options.spreadsheetId,
    sourceNames,
  );
  for (const name of sourceNames) {
    const backupRows = backup.tables[
      name
    ] as readonly (readonly SheetCellValue[])[];
    const sourceWidth = (sourceHeaders[name] as readonly string[]).length;
    if (!matchesExpectedTable(readback[name] ?? [], backupRows, sourceWidth)) {
      throw new DomainValidationError(
        `Family Quest migration rollback readback validation failed for ${name}.`,
        { field: `backup.tables.${name}` },
      );
    }
  }
  const afterProperties = await readSheetProperties(options);
  const afterTitles = new Set(afterProperties.map((sheet) => sheet.title));
  for (const name of introducedTabs) {
    if (afterTitles.has(name)) {
      throw new DomainValidationError(
        `Family Quest migration rollback could not remove introduced tab ${name}.`,
        { field: `migration.rollback.${name}` },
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
  await options.serializer.runExclusive(async () => {
    assertMigrationStorageOptions(options);
    const clock = options.clock ?? createDeterministicClock();
    const now = parseIsoDateTime(clock.now(), 'clock.now');
    const validatedBackup = validateMigrationBackup(backup, {
      environment: options.environment,
      spreadsheetId: options.spreadsheetId,
    });
    await readSheetProperties(options);
    const existingState = await options.stateStore.load(
      options.environment,
      options.spreadsheetId,
    );
    if (
      existingState !== undefined &&
      existingState.backupId !== validatedBackup.backupId
    ) {
      throw new DomainValidationError(
        'Family Quest migration state belongs to a different backup.',
        { field: 'migration.state.backupId' },
      );
    }
    const planned = buildPlannedTablesFromBackup(validatedBackup);
    const baseState: FamilyQuestMigrationState = existingState ?? {
      migrationVersion: 1,
      environment: options.environment,
      spreadsheetId: options.spreadsheetId,
      backupId: validatedBackup.backupId,
      sourceLayout: validatedBackup.sourceLayout,
      sourceSchemaVersion: validatedBackup.sourceSchemaVersion,
      initializedAt: validatedBackup.exportedAt,
      planChecksumSha256: planned.checksumSha256,
      introducedTabs: deriveIntroducedTabs(validatedBackup.sourceLayout),
      startedAt: now,
      updatedAt: now,
      phase: 'rolling-back',
    };
    const rollingBackState: FamilyQuestMigrationState = {
      ...baseState,
      phase: 'rolling-back',
      updatedAt: now,
    };
    await options.stateStore.save(rollingBackState);
    try {
      await rollbackLocked(options, validatedBackup);
    } catch (error) {
      await options.stateStore.save({
        ...rollingBackState,
        phase: 'rollback-failed',
        updatedAt: parseIsoDateTime(clock.now(), 'clock.now'),
      });
      throw error;
    }
    await options.stateStore.clear(options.environment, options.spreadsheetId);
  });
}

async function recoverExistingMigration(
  options: FamilyQuestMigrationOptions,
  state: FamilyQuestMigrationState,
  clock: Clock,
): Promise<FamilyQuestMigrationResult | undefined> {
  if (
    state.environment !== options.environment ||
    state.spreadsheetId !== options.spreadsheetId
  ) {
    throw new DomainValidationError(
      'Family Quest migration state is bound to a different environment or spreadsheet.',
      { field: 'migration.state' },
    );
  }
  const backup = await options.backupStore.load(state.backupId);
  if (backup === undefined) {
    throw new DomainValidationError(
      'Family Quest migration backup is unavailable.',
      { field: 'migration.backupId' },
    );
  }
  const validatedBackup = validateMigrationBackup(backup, {
    environment: options.environment,
    spreadsheetId: options.spreadsheetId,
    backupId: state.backupId,
  });
  if (
    validatedBackup.sourceLayout !== state.sourceLayout ||
    validatedBackup.sourceSchemaVersion !== state.sourceSchemaVersion
  ) {
    throw new DomainValidationError(
      'Family Quest migration state does not match its backup.',
      { field: 'migration.state' },
    );
  }
  const planned = buildPlannedTablesFromBackup(validatedBackup);
  if (planned.checksumSha256 !== state.planChecksumSha256) {
    throw new DomainValidationError(
      'Family Quest migration state plan checksum is invalid.',
      { field: 'migration.state.planChecksumSha256' },
    );
  }
  const now = parseIsoDateTime(clock.now(), 'clock.now');
  if (state.phase === 'rolling-back' || state.phase === 'rollback-failed') {
    try {
      await rollbackLocked(options, validatedBackup);
    } catch (error) {
      await options.stateStore.save({
        ...state,
        phase: 'rollback-failed',
        updatedAt: now,
      });
      throw error;
    }
    await options.stateStore.clear(options.environment, options.spreadsheetId);
    return undefined;
  }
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
    const readbackChecksum = targetTablesChecksum(
      readback as Record<FamilyQuestV2SheetName, SheetCellValue[][]>,
    );
    if (state.phase === 'completed') {
      return {
        migrated: false,
        schemaVersion: 2,
        fromLayout: 'target-v2',
        fromSchemaVersion: validated.schemaVersion,
        backup: null,
        readbackChecksumSha256: readbackChecksum,
        notices: [],
      };
    }
    if (readbackChecksum !== state.planChecksumSha256) {
      throw new DomainValidationError(
        'Family Quest migration state conflicts with spreadsheet contents.',
        { field: 'migration.state' },
      );
    }
    await options.stateStore.save({
      ...state,
      phase: 'completed',
      updatedAt: now,
    });
    return {
      migrated: true,
      schemaVersion: 2,
      fromLayout: state.sourceLayout,
      fromSchemaVersion: state.sourceSchemaVersion,
      backup: validatedBackup,
      readbackChecksumSha256: readbackChecksum,
      notices: planned.notices,
    };
  }
  if (state.phase === 'completed') {
    throw new DomainValidationError(
      'Family Quest migration state conflicts with spreadsheet layout.',
      { field: 'migration.state' },
    );
  }
  try {
    await rollbackLocked(options, validatedBackup);
  } catch (error) {
    await options.stateStore.save({
      ...state,
      phase: 'rollback-failed',
      updatedAt: now,
    });
    throw error;
  }
  await options.stateStore.clear(options.environment, options.spreadsheetId);
  return undefined;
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
    assertMigrationStorageOptions(options);
    const clock = options.clock ?? createDeterministicClock();
    await readSheetProperties(options);
    const existingState = await options.stateStore.load(
      options.environment,
      options.spreadsheetId,
    );
    if (existingState !== undefined) {
      const recovered = await recoverExistingMigration(
        options,
        existingState,
        clock,
      );
      if (recovered !== undefined) {
        return recovered;
      }
    }
    const startedAt = parseIsoDateTime(clock.now(), 'clock.now');
    const fixedClock: Clock = { now: () => startedAt };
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
          readback as Record<FamilyQuestV2SheetName, SheetCellValue[][]>,
        ),
        notices: [],
      };
    }
    const built = await buildMigrationPlan({ ...options, clock: fixedClock });
    if (built.plan.unresolved.length > 0) {
      throw new DomainValidationError(
        `Family Quest migration has ${built.plan.unresolved.length} unresolved legacy row(s); no changes were made.`,
        { field: 'migration.unresolved' },
      );
    }
    const backup = createMigrationBackup(
      built,
      options.environment,
      options.spreadsheetId,
      startedAt,
    );
    validateMigrationBackup(backup, {
      environment: options.environment,
      spreadsheetId: options.spreadsheetId,
      backupId: backup.backupId,
    });
    await options.backupStore.save(backup.backupId, backup);
    const durableBackup = await options.backupStore.load(backup.backupId);
    if (durableBackup === undefined) {
      throw new DomainValidationError(
        'Family Quest migration backup could not be verified as durable.',
        { field: 'migration.backupId' },
      );
    }
    const verifiedBackup = validateMigrationBackup(durableBackup, {
      environment: options.environment,
      spreadsheetId: options.spreadsheetId,
      backupId: backup.backupId,
    });
    if (verifiedBackup.checksumSha256 !== backup.checksumSha256) {
      throw new DomainValidationError(
        'Family Quest migration backup changed during persistence.',
        { field: 'migration.backupId' },
      );
    }
    const properties = await readSheetProperties(options);
    const existingTitles = properties.map((sheet) => sheet.title);
    const existingTitleSet = new Set(existingTitles);
    const missingTabs = FAMILY_QUEST_V2_SHEET_NAMES.filter(
      (name) => !existingTitleSet.has(name),
    );
    const introducedTabs = deriveIntroducedTabs(built.plan.sourceLayout);
    let state: FamilyQuestMigrationState = {
      migrationVersion: 1,
      environment: options.environment,
      spreadsheetId: options.spreadsheetId,
      backupId: verifiedBackup.backupId,
      sourceLayout: built.plan.sourceLayout,
      sourceSchemaVersion: built.plan.sourceSchemaVersion,
      initializedAt: startedAt,
      planChecksumSha256: built.plan.checksumSha256,
      introducedTabs,
      startedAt,
      updatedAt: startedAt,
      phase: 'prepared',
    };
    await options.stateStore.save(state);
    const persistedState = await options.stateStore.load(
      options.environment,
      options.spreadsheetId,
    );
    if (
      persistedState === undefined ||
      persistedState.backupId !== state.backupId ||
      persistedState.planChecksumSha256 !== state.planChecksumSha256
    ) {
      await options.stateStore.clear(
        options.environment,
        options.spreadsheetId,
      );
      throw new DomainValidationError(
        'Family Quest migration state could not be verified as durable.',
        { field: 'migration.state' },
      );
    }
    state = persistedState;
    const savePhase = async (
      phase: FamilyQuestMigrationPhase,
    ): Promise<void> => {
      state = {
        ...state,
        phase,
        updatedAt: parseIsoDateTime(clock.now(), 'clock.now'),
      };
      await options.stateStore.save(state);
    };
    try {
      if (missingTabs.length > 0) {
        await options.transport.batchUpdateSpreadsheet(
          options.spreadsheetId,
          missingTabs.map((title) => ({
            addSheet: { properties: { title } },
          })),
        );
      }
      await savePhase('tabs-added');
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
      await savePhase('data-written');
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
      await savePhase('meta-written');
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
        readback as Record<FamilyQuestV2SheetName, SheetCellValue[][]>,
      );
      if (readbackChecksum !== built.plan.checksumSha256) {
        throw new DomainValidationError(
          'Family Quest migration readback checksum does not match the plan.',
          { field: 'migration.checksumSha256' },
        );
      }
      await savePhase('completed');
      return {
        migrated: true,
        schemaVersion: 2,
        fromLayout: built.plan.sourceLayout,
        fromSchemaVersion: built.plan.sourceSchemaVersion,
        backup: verifiedBackup,
        readbackChecksumSha256: readbackChecksum,
        notices: built.plan.notices,
      };
    } catch (error) {
      const rollbackState: FamilyQuestMigrationState = {
        ...state,
        phase: 'rolling-back',
        updatedAt: parseIsoDateTime(clock.now(), 'clock.now'),
      };
      await options.stateStore.save(rollbackState);
      try {
        await rollbackLocked(options, backup);
        await options.stateStore.clear(
          options.environment,
          options.spreadsheetId,
        );
      } catch {
        await options.stateStore.save({
          ...rollbackState,
          phase: 'rollback-failed',
          updatedAt: parseIsoDateTime(clock.now(), 'clock.now'),
        });
        throw new DomainValidationError(
          'Family Quest migration failed and rollback could not be verified.',
          { field: 'migration.rollback' },
        );
      }
      throw error;
    }
  });
}
