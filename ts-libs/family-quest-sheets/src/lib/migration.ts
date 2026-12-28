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
  const names = Object.keys(backup.tables).sort();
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

function buildMetaRows(
  layout: FamilyQuestMigrationSourceLayout,
  sourceTables: Readonly<Record<string, string[][]>>,
  clock: Clock,
  issues: FamilyQuestMigrationIssue[],
): string[][] {
  const values = new Map<string, string>();
  if (layout === 'repository-v1') {
    const metaRows = sourceTables['Meta'] ?? [];
    const duplicate = new Set<string>();
    for (const row of metaRows.slice(1)) {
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
  }
  let initializedAt: string;
  const sourceInitializedAt = values.get('initializedAt');
  if (sourceInitializedAt === undefined) {
    initializedAt = clock.now();
  } else {
    try {
      initializedAt = parseIsoDateTime(
        sourceInitializedAt,
        'Meta.initializedAt',
      );
    } catch {
      issues.push({
        tab: 'Meta',
        rowNumber: null,
        code: 'invalid-meta-initializedAt',
        field: 'Meta.initializedAt',
      });
      initializedAt = clock.now();
    }
  }
  return [
    ['key', 'value'],
    ['schemaVersion', '2'],
    ['layoutName', 'family-quest'],
    ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
    ['initializedAt', initializedAt],
  ];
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
  const rawTables = await readRawTables(
    options.transport,
    options.spreadsheetId,
    sourceLayoutNames(layout),
  );
  const source = normalizeSourceTables(layout, rawTables, issues);
  const targetTables = targetTablesWithHeaders();
  const sourceHeaders = sourceLayoutHeaders(layout);

  const addRow = (
    tab: FamilyQuestV2SheetName,
    mapped: string[],
    rowNumber: number,
  ): void => {
    const expectedWidth = FAMILY_QUEST_V2_SHEET_HEADERS[tab].length;
    const normalized = [
      ...mapped.slice(0, expectedWidth),
      ...new Array<string>(Math.max(0, expectedWidth - mapped.length)).fill(''),
    ];
    targetTables[tab].push(normalized);
    validateMappedRow(tab, normalized, rowNumber, issues);
  };

  if (layout === 'legacy-live-17-tab') {
    for (const [sourceTab, headers] of Object.entries(sourceHeaders)) {
      if (
        !(FAMILY_QUEST_V2_SHEET_NAMES as readonly string[]).includes(sourceTab)
      ) {
        continue;
      }
      const targetTab = sourceTab as FamilyQuestV2SheetName;
      for (const entry of source.rows[sourceTab] ?? []) {
        const mapped = mapByHeader(
          headers,
          FAMILY_QUEST_V2_SHEET_HEADERS[targetTab],
          entry.row,
        );
        addRow(targetTab, mapped, entry.rowNumber);
      }
    }
  } else {
    const mapGeneric = (
      targetTab: FamilyQuestV2SheetName,
      sourceTab: string,
      transform?: (mapped: string[], rowNumber: number) => string[],
    ): void => {
      const headers = sourceHeaders[sourceTab] ?? [];
      for (const entry of source.rows[sourceTab] ?? []) {
        const base = mapByHeader(
          headers,
          FAMILY_QUEST_V2_SHEET_HEADERS[targetTab],
          entry.row,
        );
        addRow(
          targetTab,
          transform === undefined ? base : transform(base, entry.rowNumber),
          entry.rowNumber,
        );
      }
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

    for (const entry of source.rows['QuestProgress'] ?? []) {
      const get = getterFor(sourceHeaders['QuestProgress'] ?? [], entry.row);
      const mapped = FAMILY_QUEST_V2_SHEET_HEADERS.QuestProgress.map(
        (header) => {
          switch (header) {
            case 'id':
              return get('id');
            case 'questId':
              return get('questId');
            case 'eventType':
              return get('type');
            case 'actorId':
              return get('actorMemberId');
            case 'occurredAt':
              return get('occurredAt');
            case 'revision':
              return get('revision');
            case 'note':
              return get('note');
            default:
              return '';
          }
        },
      );
      addRow('QuestProgress', mapped, entry.rowNumber);
    }

    for (const entry of source.rows['Revisions'] ?? []) {
      const get = getterFor(sourceHeaders['Revisions'] ?? [], entry.row);
      const mapped = FAMILY_QUEST_V2_SHEET_HEADERS.Revisions.map((header) => {
        switch (header) {
          case 'id':
            return get('id');
          case 'entityType':
            return 'quest';
          case 'entityId':
            return get('questId');
          case 'actorId':
            return get('actorMemberId');
          case 'occurredAt':
            return get('recordedAt');
          case 'operation':
            return get('action');
          case 'newVersion':
            return get('revision');
          case 'schemaVersion':
            return get('schemaVersion');
          case 'snapshot':
            return normalizeJsonCell(get('snapshot'));
          default:
            return '';
        }
      });
      addRow('Revisions', mapped, entry.rowNumber);
    }

    for (const entry of source.rows['Invitations'] ?? []) {
      const get = getterFor(sourceHeaders['Invitations'] ?? [], entry.row);
      const mapped = FAMILY_QUEST_V2_SHEET_HEADERS.Invitations.map((header) => {
        switch (header) {
          case 'id':
            return get('id');
          case 'recipientReference':
            return get('recipientLabel');
          case 'tokenHash':
            return get('tokenHash');
          case 'intendedRole':
            return get('role');
          case 'expiresAt':
            return get('expiresAt');
          case 'status':
            return get('status');
          case 'issuerId':
            return get('issuedByMemberId');
          case 'claimedBy':
            return get('acceptedByMemberId');
          case 'createdAt':
            return get('issuedAt');
          case 'recipientIdentityProvider':
            return get('recipientIdentityProvider');
          case 'recipientIdentitySubject':
            return get('recipientIdentitySubject');
          case 'revokedAt':
            return get('revokedAt');
          default:
            return '';
        }
      });
      addRow('Invitations', mapped, entry.rowNumber);
    }

    for (const entry of source.rows['Assets'] ?? []) {
      const get = getterFor(sourceHeaders['Assets'] ?? [], entry.row);
      const questId = get('questId');
      const mapped = FAMILY_QUEST_V2_SHEET_HEADERS.Assets.map((header) => {
        switch (header) {
          case 'id':
            return get('id');
          case 'entityType':
            return questId === '' ? '' : 'quest';
          case 'entityId':
            return questId;
          case 'driveFileId':
            return get('storageKey');
          case 'sha256':
            return get('checksumSha256');
          case 'ownerMemberId':
            return get('ownerMemberId');
          case 'kind':
            return get('kind');
          case 'mediaType':
            return get('mediaType');
          case 'byteSize':
            return get('byteSize');
          case 'storageProvider':
            return get('storageProvider');
          case 'visibility':
            return get('visibility');
          case 'createdAt':
            return get('createdAt');
          default:
            return '';
        }
      });
      addRow('Assets', mapped, entry.rowNumber);
    }

    for (const entry of source.rows['Requests'] ?? []) {
      const get = getterFor(sourceHeaders['Requests'] ?? [], entry.row);
      const rawFingerprint = get('fingerprint');
      let fingerprint = rawFingerprint;
      if (!/^[a-fA-F0-9]{64}$/.test(rawFingerprint)) {
        fingerprint = sha256Hex(rawFingerprint);
        notices.push({
          tab: 'MutationJournal',
          rowNumber: entry.rowNumber,
          code: 'hashed-legacy-fingerprint',
          field: 'fingerprint',
        });
      }
      const mapped = FAMILY_QUEST_V2_SHEET_HEADERS.MutationJournal.map(
        (header) => {
          switch (header) {
            case 'requestKey':
              return get('requestKey');
            case 'actorKey':
              return get('actorKey');
            case 'idempotencyKey':
              return get('idempotencyKey');
            case 'operation':
              return get('operation');
            case 'fingerprint':
              return fingerprint;
            case 'status':
              return get('status');
            case 'createdAt':
              return get('createdAt');
            case 'updatedAt':
              return get('updatedAt');
            case 'result':
              return normalizeJsonCell(get('result'));
            default:
              return '';
          }
        },
      );
      addRow('MutationJournal', mapped, entry.rowNumber);
    }
    if ((source.rows['Requests'] ?? []).length > 0) {
      notices.push({
        tab: 'Requests',
        rowNumber: null,
        code: 'mapped-to-mutation-journal',
      });
    }
  }

  targetTables.Meta = buildMetaRows(layout, source.tables, clock, issues);
  try {
    validateFamilyQuestV2Table('Meta', targetTables.Meta);
  } catch (error) {
    const field =
      error instanceof DomainValidationError &&
      typeof error.details?.['field'] === 'string'
        ? error.details['field']
        : undefined;
    issues.push({
      tab: 'Meta',
      rowNumber: null,
      code: 'invalid-meta',
      ...(field === undefined ? {} : { field }),
    });
  }

  if (issues.length === 0) {
    try {
      validateFamilyQuestV2Tables(targetTables);
    } catch (error) {
      const field =
        error instanceof DomainValidationError &&
        typeof error.details?.['field'] === 'string'
          ? error.details['field']
          : undefined;
      issues.push({
        tab: field?.split('.')[0] ?? 'schema',
        rowNumber: null,
        code: 'validation-failure',
        ...(field === undefined ? {} : { field }),
      });
    }
  }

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
      const missingTabs = FAMILY_QUEST_V2_SHEET_NAMES.filter(
        (name) => !existingTitles.includes(name),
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
        existingTitles.includes(name),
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
