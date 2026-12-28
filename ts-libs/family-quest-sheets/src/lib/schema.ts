import {
  AuthorizationError,
  DomainValidationError,
  createDeterministicClock,
  type Clock,
} from '@peterjokumsen/family-quest/domain';
import type { WriteSerializer } from './serializer';
import type {
  GoogleSheetsTransport,
  SheetCellValue,
  SheetsTransportDataUpdate,
} from './transport';

export const FAMILY_QUEST_SHEETS_SCHEMA_VERSION = 1;

export const FAMILY_QUEST_SHEET_NAMES = [
  'Meta',
  'Members',
  'Characters',
  'Quests',
  'QuestProgress',
  'Revisions',
  'Invitations',
  'Assets',
  'Requests',
] as const;

export const FAMILY_QUEST_V2_SHEET_NAMES = [
  'Characters',
  'Abilities',
  'Quests',
  'QuestProgress',
  'QuestMilestones',
  'Adventures',
  'Inventory',
  'Locations',
  'Villains',
  'Prompts',
  'Campaign',
  'Members',
  'Invitations',
  'Revisions',
  'Requests',
  'Assets',
  'GuideBlocks',
  'Meta',
  'MutationJournal',
] as const;

export type FamilyQuestSheetName = (typeof FAMILY_QUEST_SHEET_NAMES)[number];
export type FamilyQuestV2SheetName =
  (typeof FAMILY_QUEST_V2_SHEET_NAMES)[number];

export const FAMILY_QUEST_SHEET_HEADERS: Readonly<
  Record<FamilyQuestSheetName, readonly string[]>
> = {
  Meta: ['key', 'value'],
  Members: [
    'id',
    'displayName',
    'role',
    'status',
    'createdAt',
    'identityProvider',
    'identitySubject',
  ],
  Characters: ['id', 'memberId', 'name', 'title'],
  Quests: [
    'id',
    'title',
    'description',
    'status',
    'revision',
    'createdAt',
    'updatedAt',
    'createdByMemberId',
    'completion',
    'completionHistory',
    'dispute',
    'disputeResolution',
  ],
  QuestProgress: [
    'id',
    'questId',
    'revision',
    'type',
    'actorMemberId',
    'occurredAt',
    'note',
  ],
  Revisions: [
    'id',
    'schemaVersion',
    'questId',
    'revision',
    'action',
    'actorMemberId',
    'recordedAt',
    'snapshot',
  ],
  Invitations: [
    'id',
    'recipientLabel',
    'recipientIdentityProvider',
    'recipientIdentitySubject',
    'role',
    'tokenHash',
    'issuedByMemberId',
    'issuedAt',
    'expiresAt',
    'status',
    'acceptedByMemberId',
    'revokedAt',
  ],
  Assets: [
    'id',
    'questId',
    'ownerMemberId',
    'kind',
    'mediaType',
    'byteSize',
    'checksumSha256',
    'storageProvider',
    'storageKey',
    'visibility',
    'createdAt',
  ],
  Requests: [
    'requestKey',
    'actorKey',
    'idempotencyKey',
    'operation',
    'fingerprint',
    'status',
    'createdAt',
    'updatedAt',
    'result',
  ],
};

export const FAMILY_QUEST_V2_SHEET_HEADERS: Readonly<
  Record<FamilyQuestV2SheetName, readonly string[]>
> = {
  Characters: [
    'id',
    'name',
    'title',
    'class',
    'summary',
    'signatureAbility',
    'equipment',
    'comicWeakness',
    'visualContinuity',
    'personalQuest',
    'canonStatus',
    'revision',
    'updatedAt',
    'sourceBlockId',
    'memberId',
  ],
  Abilities: [
    'id',
    'characterId',
    'name',
    'description',
    'isUltimate',
    'isSignature',
    'sortOrder',
    'revision',
  ],
  Quests: [
    'id',
    'title',
    'objective',
    'description',
    'dueDate',
    'status',
    'reward',
    'completedDate',
    'completedByMemberId',
    'revision',
    'updatedAt',
    'sourceBlockId',
    'sourceNote',
    'createdAt',
    'createdByMemberId',
    'completion',
    'completionHistory',
    'dispute',
    'disputeResolution',
  ],
  QuestProgress: [
    'id',
    'questId',
    'eventType',
    'actorId',
    'occurredAt',
    'previousStatus',
    'newStatus',
    'reason',
    'relatedEventId',
    'revision',
    'sourceBlockId',
    'note',
  ],
  QuestMilestones: [
    'id',
    'questId',
    'title',
    'description',
    'dueDate',
    'isCompleted',
    'sortOrder',
    'sourceBlockId',
  ],
  Adventures: [
    'id',
    'episode',
    'title',
    'questId',
    'locationId',
    'occurredDate',
    'description',
    'newCanon',
    'xp',
    'status',
    'revision',
    'updatedAt',
    'sourceBlockId',
  ],
  Inventory: [
    'id',
    'name',
    'rarity',
    'effect',
    'characterId',
    'revision',
    'sourceBlockId',
  ],
  Locations: [
    'id',
    'name',
    'description',
    'status',
    'questId',
    'revision',
    'sourceBlockId',
  ],
  Villains: ['id', 'name', 'description', 'revision', 'sourceBlockId'],
  Prompts: ['id', 'name', 'style', 'prompt', 'sourceBlockId'],
  Campaign: ['id', 'title', 'content', 'revision', 'sourceBlockId'],
  Members: [
    'id',
    'identityProviderSubject',
    'displayName',
    'role',
    'status',
    'createdAt',
    'updatedAt',
    'identityProvider',
    'identitySubject',
  ],
  Invitations: [
    'id',
    'recipientReference',
    'tokenHash',
    'intendedRole',
    'expiresAt',
    'status',
    'issuerId',
    'claimedBy',
    'createdAt',
    'claimedAt',
    'recipientIdentityProvider',
    'recipientIdentitySubject',
    'revokedAt',
  ],
  Revisions: [
    'id',
    'entityType',
    'entityId',
    'actorId',
    'occurredAt',
    'operation',
    'previousVersion',
    'newVersion',
    'reason',
    'idempotencyKey',
    'schemaVersion',
    'snapshot',
    'previousSnapshot',
  ],
  Requests: [
    'id',
    'type',
    'payload',
    'requesterId',
    'requestedAt',
    'targetEntityId',
    'targetVersion',
    'status',
    'attemptId',
    'attemptCount',
    'claimedAt',
    'leaseUntil',
    'resultReferences',
    'errorSummary',
    'updatedAt',
    'revision',
    'idempotencyKey',
    'processorId',
  ],
  Assets: [
    'id',
    'entityType',
    'entityId',
    'screen',
    'purpose',
    'style',
    'theme',
    'driveFileId',
    'version',
    'altText',
    'sortOrder',
    'enabled',
    'fileName',
    'folder',
    'sourceBlockId',
    'sourceReference',
    'sha256',
    'ownerMemberId',
    'kind',
    'mediaType',
    'byteSize',
    'storageProvider',
    'visibility',
    'createdAt',
  ],
  GuideBlocks: [
    'blockId',
    'sortOrder',
    'markdown',
    'sourcePage',
    'sourceSequence',
  ],
  Meta: ['key', 'value'],
  MutationJournal: [
    'requestKey',
    'actorKey',
    'idempotencyKey',
    'operation',
    'fingerprint',
    'status',
    'createdAt',
    'updatedAt',
    'result',
  ],
};

export function sheetReadRange(name: FamilyQuestSheetName): string {
  return name;
}

export function sheetWriteRange(name: FamilyQuestSheetName): string {
  return `${name}!A1`;
}

export interface SheetSchemaOperationOptions {
  readonly transport: GoogleSheetsTransport;
  readonly spreadsheetId: string;
  readonly serializer?: WriteSerializer;
  readonly clock?: Clock;
}

export interface FamilyQuestSchemaResult {
  readonly schemaVersion: number;
  readonly fromVersion: number | null;
  readonly initialized: boolean;
  readonly migrated: boolean;
  readonly createdSheets: readonly FamilyQuestSheetName[];
}

function rangeSheetName(range: string): string {
  return range.split('!')[0] as string;
}

function normalizeFamilyQuestSheetCell(
  name: FamilyQuestSheetName,
  cell: SheetCellValue,
): string {
  if (typeof cell === 'string') {
    return cell;
  }
  if (typeof cell === 'boolean') {
    return cell ? 'true' : 'false';
  }
  if (Number.isSafeInteger(cell)) {
    return String(cell);
  }
  throw new DomainValidationError(
    `Family Quest sheet ${name} contains an unsupported numeric value.`,
    { field: `${name}.row` },
  );
}

export function normalizeFamilyQuestSheetRows(
  name: FamilyQuestSheetName,
  values: readonly (readonly SheetCellValue[])[],
): string[][] {
  const width = FAMILY_QUEST_SHEET_HEADERS[name].length;
  return values
    .map((row, index) => {
      if (row.length > width) {
        throw new DomainValidationError(
          `Family Quest sheet ${name} row ${index + 2} has too many columns.`,
          { field: `${name}.row` },
        );
      }
      return [
        ...row.map((cell) => normalizeFamilyQuestSheetCell(name, cell)),
        ...new Array<string>(width - row.length).fill(''),
      ];
    })
    .filter((row) => row.some((cell) => cell !== ''));
}

export function assertFamilyQuestSheetHeader(
  name: FamilyQuestSheetName,
  headerRow: readonly string[] | undefined,
): void {
  const expected = FAMILY_QUEST_SHEET_HEADERS[name];
  if (
    headerRow?.length !== expected.length ||
    expected.some(
      (header, index) => header !== (headerRow as readonly string[])[index],
    )
  ) {
    throw new DomainValidationError(
      `Family Quest sheet ${name} has unexpected headers.`,
      { field: `${name}.headers` },
    );
  }
}

function parseSchemaVersionFromRows(
  rows: readonly (readonly string[])[],
): number {
  if (rows.length === 0) {
    throw new DomainValidationError('Meta sheet is missing schemaVersion.', {
      field: 'Meta.schemaVersion',
    });
  }
  assertFamilyQuestSheetHeader('Meta', rows[0]);
  const versionRow = rows.slice(1).find((row) => row[0] === 'schemaVersion');
  if (versionRow === undefined) {
    throw new DomainValidationError('Meta sheet is missing schemaVersion.', {
      field: 'Meta.schemaVersion',
    });
  }
  const raw = versionRow[1] as string;
  if (!/^\d+$/.test(raw)) {
    throw new DomainValidationError(
      'Meta schemaVersion must be a non-negative integer.',
      { field: 'Meta.schemaVersion' },
    );
  }
  return Number.parseInt(raw, 10);
}

interface SchemaState {
  readonly existingSheets: readonly string[];
  readonly values: Partial<Record<FamilyQuestSheetName, string[][]>>;
  readonly version: number | null;
}

async function readSchemaState(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
): Promise<SchemaState> {
  const metadata = await transport.getSpreadsheet(spreadsheetId);
  const existingSheets = metadata.sheets.map((sheet) => sheet.properties.title);
  const existingSet = new Set(existingSheets);
  const existingRequired = FAMILY_QUEST_SHEET_NAMES.filter((name) =>
    existingSet.has(name),
  );
  const ranges = existingRequired.map((name) => sheetReadRange(name));
  const valueRanges =
    ranges.length === 0
      ? []
      : await transport.batchGetValues(spreadsheetId, ranges);
  const values: Partial<Record<FamilyQuestSheetName, string[][]>> = {};
  for (const valueRange of valueRanges) {
    const name = rangeSheetName(valueRange.range) as FamilyQuestSheetName;
    values[name] = normalizeFamilyQuestSheetRows(name, valueRange.values ?? []);
  }
  const meta = values.Meta;
  const version =
    meta !== undefined && meta.length > 0
      ? parseSchemaVersionFromRows(meta)
      : null;
  return { existingSheets, values, version };
}

function validateCurrentSchemaState(state: SchemaState): void {
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    const rows = state.values[name];
    if (rows === undefined) {
      throw new DomainValidationError(
        `Family Quest sheet ${name} is missing from the spreadsheet.`,
        { field: `${name}.missing` },
      );
    }
    if (rows.length === 0) {
      throw new DomainValidationError(
        `Family Quest sheet ${name} is missing headers.`,
        { field: `${name}.headers` },
      );
    }
    assertFamilyQuestSheetHeader(name, rows[0]);
  }
}

function requireSerializer(
  options: SheetSchemaOperationOptions,
  operation: string,
): WriteSerializer {
  if (options.serializer === undefined) {
    throw new AuthorizationError(
      `Family Quest Sheets ${operation} requires an explicit single-writer serializer.`,
    );
  }
  return options.serializer;
}

async function writeSchemaLayoutLocked(
  options: SheetSchemaOperationOptions,
  state: SchemaState,
  clock: Clock,
): Promise<FamilyQuestSchemaResult> {
  const { transport, spreadsheetId } = options;
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    const rows = state.values[name];
    if (rows !== undefined && rows.length > 0) {
      assertFamilyQuestSheetHeader(name, rows[0]);
    }
  }

  const missingSheets = FAMILY_QUEST_SHEET_NAMES.filter(
    (name) => !state.existingSheets.includes(name),
  );
  if (missingSheets.length > 0) {
    await transport.batchUpdateSpreadsheet(
      spreadsheetId,
      missingSheets.map((title) => ({
        addSheet: { properties: { title } },
      })),
    );
  }

  const updates: SheetsTransportDataUpdate[] = [];
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    const rows = state.values[name];
    const headers = FAMILY_QUEST_SHEET_HEADERS[name];
    if (rows === undefined || rows.length === 0) {
      const values =
        name === 'Meta'
          ? [
              [...headers],
              ['schemaVersion', String(FAMILY_QUEST_SHEETS_SCHEMA_VERSION)],
              ['initializedAt', clock.now()],
            ]
          : [[...headers]];
      updates.push({
        range: sheetWriteRange(name),
        majorDimension: 'ROWS',
        values,
      });
    } else if (
      name === 'Meta' &&
      state.version !== FAMILY_QUEST_SHEETS_SCHEMA_VERSION
    ) {
      const updatedMeta = rows.map((row) =>
        row[0] === 'schemaVersion'
          ? [row[0] as string, String(FAMILY_QUEST_SHEETS_SCHEMA_VERSION)]
          : row,
      );
      updates.push({
        range: sheetWriteRange(name),
        majorDimension: 'ROWS',
        values: updatedMeta,
      });
    }
  }
  await transport.batchUpdateValues(spreadsheetId, updates, 'RAW');

  return {
    schemaVersion: FAMILY_QUEST_SHEETS_SCHEMA_VERSION,
    fromVersion: state.version,
    initialized: state.version === null,
    migrated: state.version !== null,
    createdSheets: missingSheets,
  };
}

async function ensureSchemaLocked(
  options: SheetSchemaOperationOptions,
  operation: 'initialize' | 'migrate',
): Promise<FamilyQuestSchemaResult> {
  const clock = options.clock ?? createDeterministicClock();
  const state = await readSchemaState(options.transport, options.spreadsheetId);

  if (state.version === FAMILY_QUEST_SHEETS_SCHEMA_VERSION) {
    validateCurrentSchemaState(state);
    return {
      schemaVersion: FAMILY_QUEST_SHEETS_SCHEMA_VERSION,
      fromVersion: state.version,
      initialized: false,
      migrated: false,
      createdSheets: [],
    };
  }

  if (state.version === null) {
    if (operation === 'migrate') {
      throw new DomainValidationError(
        'Family Quest sheet schema is not initialized.',
        { field: 'schema' },
      );
    }
    return writeSchemaLayoutLocked(options, state, clock);
  }

  if (state.version > FAMILY_QUEST_SHEETS_SCHEMA_VERSION) {
    throw new DomainValidationError(
      `Unsupported Family Quest sheet schema version ${state.version}; latest supported is ${FAMILY_QUEST_SHEETS_SCHEMA_VERSION}.`,
      { field: 'schemaVersion' },
    );
  }

  if (operation === 'initialize') {
    throw new DomainValidationError(
      `Family Quest sheet schema version ${state.version} requires explicit migration to version ${FAMILY_QUEST_SHEETS_SCHEMA_VERSION}.`,
      { field: 'schemaVersion' },
    );
  }

  return writeSchemaLayoutLocked(options, state, clock);
}

export async function initializeFamilyQuestSchema(
  options: SheetSchemaOperationOptions,
): Promise<FamilyQuestSchemaResult> {
  const serializer = requireSerializer(options, 'initialization');
  return serializer.runExclusive(() =>
    ensureSchemaLocked(options, 'initialize'),
  );
}

export async function migrateFamilyQuestSchema(
  options: SheetSchemaOperationOptions,
): Promise<FamilyQuestSchemaResult> {
  const serializer = requireSerializer(options, 'migration');
  return serializer.runExclusive(() => ensureSchemaLocked(options, 'migrate'));
}

export interface InspectedFamilyQuestSchema {
  readonly schemaVersion: number | null;
  readonly missingSheets: readonly FamilyQuestSheetName[];
  readonly tables: Partial<Record<FamilyQuestSheetName, string[][]>>;
}

export async function inspectFamilyQuestSchema(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
): Promise<InspectedFamilyQuestSchema> {
  const state = await readSchemaState(transport, spreadsheetId);
  return {
    schemaVersion: state.version,
    missingSheets: FAMILY_QUEST_SHEET_NAMES.filter(
      (name) => !state.existingSheets.includes(name),
    ),
    tables: state.values,
  };
}

export async function readFamilyQuestSheetTables(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
  names: readonly FamilyQuestSheetName[],
): Promise<Record<FamilyQuestSheetName, string[][]>> {
  const metadata = await transport.getSpreadsheet(spreadsheetId);
  const titles = new Set(
    metadata.sheets.map((sheet) => sheet.properties.title),
  );
  for (const required of FAMILY_QUEST_SHEET_NAMES) {
    if (!titles.has(required)) {
      throw new DomainValidationError(
        `Family Quest sheet ${required} is missing from the spreadsheet.`,
        { field: `${required}.missing` },
      );
    }
  }
  const namesToRead: FamilyQuestSheetName[] = Array.from(
    new Set<FamilyQuestSheetName>(['Meta', ...names]),
  );
  const valueRanges = await transport.batchGetValues(
    spreadsheetId,
    namesToRead.map((name) => sheetReadRange(name)),
  );
  const tables: Partial<Record<FamilyQuestSheetName, string[][]>> = {};
  for (const valueRange of valueRanges) {
    const name = rangeSheetName(valueRange.range) as FamilyQuestSheetName;
    tables[name] = normalizeFamilyQuestSheetRows(name, valueRange.values ?? []);
  }
  const meta = tables.Meta as string[][];
  const version = parseSchemaVersionFromRows(meta);
  if (version !== FAMILY_QUEST_SHEETS_SCHEMA_VERSION) {
    throw new DomainValidationError(
      `Family Quest sheet schema version ${version} is not current (${FAMILY_QUEST_SHEETS_SCHEMA_VERSION}).`,
      { field: 'schemaVersion' },
    );
  }
  for (const name of names) {
    const rows = tables[name] as string[][];
    if (rows.length === 0) {
      throw new DomainValidationError(
        `Family Quest sheet ${name} is missing headers.`,
        { field: `${name}.headers` },
      );
    }
    assertFamilyQuestSheetHeader(name, rows[0]);
  }
  const result: Partial<Record<FamilyQuestSheetName, string[][]>> = {};
  for (const name of names) {
    result[name] = tables[name] as string[][];
  }
  return result as Record<FamilyQuestSheetName, string[][]>;
}

export async function readCurrentFamilyQuestSchema(
  transport: GoogleSheetsTransport,
  spreadsheetId: string,
): Promise<Record<FamilyQuestSheetName, string[][]>> {
  const tables = await readFamilyQuestSheetTables(
    transport,
    spreadsheetId,
    FAMILY_QUEST_SHEET_NAMES,
  );
  return tables;
}

export async function writeFamilyQuestSheetTables(
  options: SheetSchemaOperationOptions,
  tables: Readonly<Partial<Record<FamilyQuestSheetName, string[][]>>>,
): Promise<void> {
  const updates = (Object.keys(tables) as FamilyQuestSheetName[])
    .filter((name) => tables[name] !== undefined)
    .map((name) => ({
      range: sheetWriteRange(name),
      majorDimension: 'ROWS' as const,
      values: tables[name] as string[][],
    }));
  await options.transport.batchUpdateValues(
    options.spreadsheetId,
    updates,
    'RAW',
  );
}
