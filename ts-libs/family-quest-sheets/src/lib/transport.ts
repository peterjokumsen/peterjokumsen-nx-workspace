export type SheetCellValue = string | number | boolean;
export type SheetInputCell = SheetCellValue | null | undefined;
export type SheetValues = readonly (readonly SheetCellValue[])[];
export type SheetInputValues = readonly (readonly SheetInputCell[])[];

export interface SheetsTransportValueRange {
  readonly range: string;
  readonly majorDimension?: 'ROWS';
  readonly values?: SheetValues;
}

export interface SheetsTransportDataUpdate {
  readonly range: string;
  readonly majorDimension?: 'ROWS' | 'COLUMNS';
  readonly values: SheetInputValues;
}

export interface SheetMetadataProperties {
  readonly sheetId: number;
  readonly title: string;
  readonly gridProperties?: {
    readonly rowCount: number;
    readonly columnCount: number;
  };
}

export interface SpreadsheetMetadata {
  readonly spreadsheetId: string;
  readonly title: string;
  readonly sheets: readonly {
    readonly properties: SheetMetadataProperties;
  }[];
}

export interface BatchUpdateSpreadsheetRequest {
  readonly addSheet?: {
    readonly properties: {
      readonly title: string;
      readonly sheetId?: number;
    };
  };
  readonly deleteSheet?: {
    readonly sheetId: number;
  };
}

export interface GoogleSheetsTransport {
  getSpreadsheet(spreadsheetId: string): Promise<SpreadsheetMetadata>;
  batchGetValues(
    spreadsheetId: string,
    ranges: readonly string[],
  ): Promise<readonly SheetsTransportValueRange[]>;
  batchUpdateValues(
    spreadsheetId: string,
    data: readonly SheetsTransportDataUpdate[],
    valueInputOption?: 'RAW' | 'USER_ENTERED',
  ): Promise<void>;
  batchUpdateSpreadsheet(
    spreadsheetId: string,
    requests: readonly BatchUpdateSpreadsheetRequest[],
  ): Promise<void>;
}

export class SheetsTransportError extends Error {
  readonly status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = 'SheetsTransportError';
    this.status = status;
  }
}

type FakeFailureMode = 'before' | 'partial' | 'after';

interface QueuedFailure {
  readonly mode: FakeFailureMode;
  readonly applyCount: number;
  readonly match?: (data: readonly SheetsTransportDataUpdate[]) => boolean;
}

interface FakeSheet {
  readonly sheetId: number;
  values: SheetCellValue[][];
}

interface FakeSpreadsheet {
  readonly title: string;
  readonly sheets: Map<string, FakeSheet>;
}

interface ParsedSheetRange {
  readonly sheetName: string;
  readonly startRow: number;
  readonly startColumn: number;
  readonly endRow?: number;
  readonly endColumn?: number;
  readonly hasCellPart: boolean;
  readonly hasColon: boolean;
  readonly rowOnly: boolean;
  readonly columnOnly: boolean;
}

function cloneValues(values: SheetValues): SheetCellValue[][] {
  return values.map((row) => [...row]);
}

function unquoteSheetName(value: string): string {
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function splitSheetRange(range: string): {
  readonly sheetName: string;
  readonly cellPart: string;
} {
  const separator = range.indexOf('!');
  if (separator === -1) {
    return { sheetName: unquoteSheetName(range), cellPart: '' };
  }
  return {
    sheetName: unquoteSheetName(range.slice(0, separator)),
    cellPart: range.slice(separator + 1),
  };
}

function columnToIndex(column: string): number {
  let index = 0;
  for (const character of column.toUpperCase()) {
    index = index * 26 + ((character.codePointAt(0) as number) - 64);
  }
  return index - 1;
}

function parseCellReference(
  reference: string,
  range: string,
): { readonly row: number; readonly column: number } {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(reference);
  if (match === null) {
    throw new SheetsTransportError(
      `Invalid Google Sheets range: ${range}`,
      400,
    );
  }
  const row = Number.parseInt(match[2] as string, 10) - 1;
  if (row < 0) {
    throw new SheetsTransportError(
      `Invalid Google Sheets range: ${range}`,
      400,
    );
  }
  return { row, column: columnToIndex(match[1] as string) };
}

function parseColumnReference(reference: string, range: string): number {
  const match = /^\$?([A-Za-z]{1,3})\$?$/.exec(reference);
  if (match === null) {
    throw new SheetsTransportError(
      `Invalid Google Sheets range: ${range}`,
      400,
    );
  }
  return columnToIndex(match[1] as string);
}

function parseRowReference(reference: string, range: string): number {
  const match = /^\$?(\d+)$/.exec(reference);
  if (match === null) {
    throw new SheetsTransportError(
      `Invalid Google Sheets range: ${range}`,
      400,
    );
  }
  const row = Number.parseInt(match[1] as string, 10) - 1;
  if (row < 0) {
    throw new SheetsTransportError(
      `Invalid Google Sheets range: ${range}`,
      400,
    );
  }
  return row;
}

function parseSheetRange(range: string): ParsedSheetRange {
  const { sheetName, cellPart } = splitSheetRange(range);
  if (sheetName === '') {
    throw new SheetsTransportError(
      `Invalid Google Sheets range: ${range}`,
      400,
    );
  }
  if (cellPart === '') {
    return {
      sheetName,
      startRow: 0,
      startColumn: 0,
      hasCellPart: false,
      hasColon: false,
      rowOnly: false,
      columnOnly: false,
    };
  }
  const parts = cellPart.split(':');
  if (parts.length > 2 || parts.some((part) => part === '')) {
    throw new SheetsTransportError(
      `Invalid Google Sheets range: ${range}`,
      400,
    );
  }
  const start = parts[0] as string;
  const end = parts[1];
  const hasColon = parts.length === 2;
  if (/^\$?\d+$/.test(start)) {
    if (end !== undefined && !/^\$?\d+$/.test(end)) {
      throw new SheetsTransportError(
        `Invalid Google Sheets range: ${range}`,
        400,
      );
    }
    const startRow = parseRowReference(start, range);
    const endRow = end === undefined ? startRow : parseRowReference(end, range);
    if (endRow < startRow) {
      throw new SheetsTransportError(
        `Invalid Google Sheets range: ${range}`,
        400,
      );
    }
    return {
      sheetName,
      startRow,
      endRow,
      startColumn: 0,
      hasCellPart: true,
      hasColon,
      rowOnly: true,
      columnOnly: false,
    };
  }
  if (/^\$?[A-Za-z]{1,3}\$?$/.test(start)) {
    if (end !== undefined && !/^\$?[A-Za-z]{1,3}\$?$/.test(end)) {
      throw new SheetsTransportError(
        `Invalid Google Sheets range: ${range}`,
        400,
      );
    }
    const startColumn = parseColumnReference(start, range);
    const endColumn =
      end === undefined ? startColumn : parseColumnReference(end, range);
    if (endColumn < startColumn) {
      throw new SheetsTransportError(
        `Invalid Google Sheets range: ${range}`,
        400,
      );
    }
    return {
      sheetName,
      startRow: 0,
      startColumn,
      endColumn,
      hasCellPart: true,
      hasColon,
      rowOnly: false,
      columnOnly: true,
    };
  }
  const startCell = parseCellReference(start, range);
  if (end === undefined) {
    return {
      sheetName,
      startRow: startCell.row,
      startColumn: startCell.column,
      hasCellPart: true,
      hasColon: false,
      rowOnly: false,
      columnOnly: false,
    };
  }
  if (/^\$?[A-Za-z]{1,3}\$?$/.test(end)) {
    const endColumn = parseColumnReference(end, range);
    if (endColumn < startCell.column) {
      throw new SheetsTransportError(
        `Invalid Google Sheets range: ${range}`,
        400,
      );
    }
    return {
      sheetName,
      startRow: startCell.row,
      startColumn: startCell.column,
      endColumn,
      hasCellPart: true,
      hasColon: true,
      rowOnly: false,
      columnOnly: false,
    };
  }
  if (/^\$?\d+$/.test(end)) {
    const endRow = parseRowReference(end, range);
    if (endRow < startCell.row) {
      throw new SheetsTransportError(
        `Invalid Google Sheets range: ${range}`,
        400,
      );
    }
    return {
      sheetName,
      startRow: startCell.row,
      startColumn: startCell.column,
      endRow,
      hasCellPart: true,
      hasColon: true,
      rowOnly: false,
      columnOnly: false,
    };
  }
  const endCell = parseCellReference(end, range);
  if (endCell.row < startCell.row || endCell.column < startCell.column) {
    throw new SheetsTransportError(
      `Invalid Google Sheets range: ${range}`,
      400,
    );
  }
  return {
    sheetName,
    startRow: startCell.row,
    startColumn: startCell.column,
    endRow: endCell.row,
    endColumn: endCell.column,
    hasCellPart: true,
    hasColon: true,
    rowOnly: false,
    columnOnly: false,
  };
}

function trimSheetValues(
  values: readonly (readonly SheetCellValue[])[],
): SheetCellValue[][] {
  const trimmedRows = values.map((row) => {
    let end = row.length;
    while (end > 0 && row[end - 1] === '') {
      end -= 1;
    }
    return row.slice(0, end);
  });
  let lastRow = trimmedRows.length;
  while (
    lastRow > 0 &&
    (trimmedRows[lastRow - 1] as readonly SheetCellValue[]).every(
      (cell) => cell === '',
    )
  ) {
    lastRow -= 1;
  }
  return trimmedRows.slice(0, lastRow);
}

function isInputCell(value: SheetInputCell): value is SheetCellValue {
  if (typeof value === 'string' || typeof value === 'boolean') {
    return true;
  }
  return typeof value === 'number' && Number.isFinite(value);
}

function assertInputCells(values: SheetInputValues): void {
  for (const row of values) {
    for (const cell of row) {
      if (cell === null || cell === undefined) {
        continue;
      }
      if (!isInputCell(cell)) {
        throw new SheetsTransportError(
          'Google Sheets values must be strings, finite numbers, booleans, null, or omitted.',
          400,
        );
      }
    }
  }
}

function transpose(values: SheetInputValues): SheetInputCell[][] {
  let width = 0;
  for (const row of values) {
    width = Math.max(width, row.length);
  }
  const transposed: SheetInputCell[][] = [];
  for (let column = 0; column < width; column += 1) {
    const row: SheetInputCell[] = [];
    for (const sourceRow of values) {
      row.push(sourceRow[column]);
    }
    transposed.push(row);
  }
  return transposed;
}

function sheetDimensions(rows: readonly (readonly SheetCellValue[])[]): {
  readonly rows: number;
  readonly columns: number;
} {
  let columns = 0;
  for (const row of rows) {
    columns = Math.max(columns, row.length);
  }
  return { rows: rows.length, columns };
}

/**
 * Deterministic fake Google Sheets provider used to exercise realistic API
 * request/response shapes without network or credentials. Reads model A1 range
 * bounds, trailing-empty normalization, provider cell types and missing values
 * for empty ranges. Writes are range scoped: omitted/null cells preserve
 * existing values, empty strings clear cells and writes may fail before,
 * during (partial) or after applying data to model ambiguous retries.
 */
export class FakeGoogleSheetsTransport implements GoogleSheetsTransport {
  readonly environment?: 'staging' | 'production';
  private readonly spreadsheets = new Map<string, FakeSpreadsheet>();
  private readonly failures: QueuedFailure[] = [];

  constructor(
    private readonly spreadsheetId = 'synthetic-family-quest-sheet',
    private readonly spreadsheetTitle = 'Family Quest Synthetic',
    environment?: 'staging' | 'production',
  ) {
    this.environment = environment;
    this.spreadsheets.set(spreadsheetId, {
      title: spreadsheetTitle,
      sheets: new Map(),
    });
  }

  queueBatchUpdateValuesFailure(
    mode: FakeFailureMode,
    options: {
      readonly applyCount?: number;
      readonly match?: (data: readonly SheetsTransportDataUpdate[]) => boolean;
    } = {},
  ): void {
    this.failures.push({
      mode,
      applyCount: options.applyCount ?? 1,
      match: options.match,
    });
  }

  async getSpreadsheet(spreadsheetId: string): Promise<SpreadsheetMetadata> {
    const spreadsheet = this.requireSpreadsheet(spreadsheetId);
    return {
      spreadsheetId,
      title: spreadsheet.title,
      sheets: [...spreadsheet.sheets.entries()].map(([title, sheet]) => {
        const dimensions = sheetDimensions(sheet.values);
        return {
          properties: {
            sheetId: sheet.sheetId,
            title,
            gridProperties: {
              rowCount: Math.max(1, dimensions.rows),
              columnCount: Math.max(1, dimensions.columns),
            },
          },
        };
      }),
    };
  }

  async batchGetValues(
    spreadsheetId: string,
    ranges: readonly string[],
  ): Promise<readonly SheetsTransportValueRange[]> {
    const spreadsheet = this.requireSpreadsheet(spreadsheetId);
    return ranges.map((range) => {
      const parsed = parseSheetRange(range);
      const sheet = this.requireSheet(spreadsheet, parsed.sheetName);
      const dimensions = sheetDimensions(sheet.values);
      let startRow = parsed.startRow;
      let endRow =
        parsed.endRow === undefined ? dimensions.rows - 1 : parsed.endRow;
      let startColumn = parsed.startColumn;
      let endColumn =
        parsed.endColumn === undefined
          ? dimensions.columns - 1
          : parsed.endColumn;
      if (
        parsed.hasCellPart &&
        !parsed.hasColon &&
        !parsed.rowOnly &&
        !parsed.columnOnly
      ) {
        endRow = startRow;
        endColumn = startColumn;
      }
      if (parsed.rowOnly) {
        startColumn = 0;
        endColumn = dimensions.columns - 1;
      }
      if (parsed.columnOnly) {
        startRow = 0;
        endRow = dimensions.rows - 1;
      }
      if (endRow < startRow || endColumn < startColumn) {
        return { range, majorDimension: 'ROWS' };
      }
      const values: SheetCellValue[][] = [];
      const lastRow = Math.min(endRow, dimensions.rows - 1);
      const lastColumn = Math.min(endColumn, dimensions.columns - 1);
      for (let rowIndex = startRow; rowIndex <= lastRow; rowIndex += 1) {
        const sourceRow = sheet.values[rowIndex] ?? [];
        const row: SheetCellValue[] = [];
        for (
          let columnIndex = startColumn;
          columnIndex <= lastColumn;
          columnIndex += 1
        ) {
          row.push(sourceRow[columnIndex] ?? '');
        }
        values.push(row);
      }
      const trimmed = trimSheetValues(values);
      return trimmed.length === 0
        ? { range, majorDimension: 'ROWS' }
        : {
            range,
            majorDimension: 'ROWS',
            values: cloneValues(trimmed),
          };
    });
  }

  async batchUpdateValues(
    spreadsheetId: string,
    data: readonly SheetsTransportDataUpdate[],
  ): Promise<void> {
    const spreadsheet = this.requireSpreadsheet(spreadsheetId);
    const failureIndex = this.failures.findIndex(
      (failure) => failure.match?.(data) ?? true,
    );
    const failure =
      failureIndex === -1 ? undefined : this.failures.splice(failureIndex, 1);
    const selectedFailure = failure?.[0];
    if (selectedFailure?.mode === 'before') {
      throw new SheetsTransportError(
        'Synthetic Sheets write failed before apply.',
        503,
      );
    }
    const updates =
      selectedFailure?.mode === 'partial'
        ? data.slice(0, selectedFailure.applyCount)
        : data;
    for (const update of updates) {
      this.validateRangeUpdate(spreadsheet, update);
    }
    for (const update of updates) {
      this.applyRangeUpdate(spreadsheet, update);
    }
    if (
      selectedFailure?.mode === 'partial' ||
      selectedFailure?.mode === 'after'
    ) {
      throw new SheetsTransportError(
        'Synthetic Sheets write response was ambiguous.',
        503,
      );
    }
  }

  async batchUpdateSpreadsheet(
    spreadsheetId: string,
    requests: readonly BatchUpdateSpreadsheetRequest[],
  ): Promise<void> {
    const spreadsheet = this.requireSpreadsheet(spreadsheetId);
    for (const request of requests) {
      if (request.addSheet !== undefined) {
        const { title, sheetId } = request.addSheet.properties;
        if (spreadsheet.sheets.has(title)) {
          throw new SheetsTransportError(`Sheet already exists: ${title}`, 400);
        }
        if (
          sheetId !== undefined &&
          [...spreadsheet.sheets.values()].some(
            (sheet) => sheet.sheetId === sheetId,
          )
        ) {
          throw new SheetsTransportError(
            `Sheet id already exists: ${sheetId}`,
            400,
          );
        }
        const nextSheetId = Math.max(
          -1,
          ...[...spreadsheet.sheets.values()].map((sheet) => sheet.sheetId),
        );
        spreadsheet.sheets.set(title, {
          sheetId: sheetId ?? nextSheetId + 1,
          values: [],
        });
        continue;
      }
      if (request.deleteSheet !== undefined) {
        const entry = [...spreadsheet.sheets.entries()].find(
          ([, sheet]) => sheet.sheetId === request.deleteSheet?.sheetId,
        );
        if (entry === undefined) {
          throw new SheetsTransportError(
            `Sheet id not found: ${request.deleteSheet.sheetId}`,
            400,
          );
        }
        spreadsheet.sheets.delete(entry[0]);
        continue;
      }
      throw new SheetsTransportError(
        'Unsupported synthetic spreadsheet update request.',
        400,
      );
    }
  }

  /** Test helper: copy of raw stored values for a sheet. */
  readSheet(title: string): SheetCellValue[][] {
    return cloneValues(
      this.requireSheet(this.requireSpreadsheet(this.spreadsheetId), title)
        .values,
    );
  }

  /** Test helper: overwrite raw values (simulates direct edits or backup). */
  setSheetValues(title: string, values: SheetValues): void {
    const spreadsheet = this.requireSpreadsheet(this.spreadsheetId);
    const existing = spreadsheet.sheets.get(title);
    const sheet =
      existing ??
      (() => {
        const nextSheetId = Math.max(
          -1,
          ...[...spreadsheet.sheets.values()].map((sheet) => sheet.sheetId),
        );
        const created = { sheetId: nextSheetId + 1, values: [] };
        spreadsheet.sheets.set(title, created);
        return created;
      })();
    sheet.values = cloneValues(values);
  }

  /** Test helper: remove a sheet to model missing schema/migration states. */
  deleteSheet(title: string): void {
    this.requireSpreadsheet(this.spreadsheetId).sheets.delete(title);
  }

  private resolveUpdateBounds(update: SheetsTransportDataUpdate): {
    readonly parsed: ParsedSheetRange;
    readonly rows: readonly (readonly SheetInputCell[])[];
  } {
    const parsed = parseSheetRange(update.range);
    assertInputCells(update.values);
    const rows =
      update.majorDimension === 'COLUMNS'
        ? transpose(update.values)
        : update.values.map((row) => [...row]);
    return { parsed, rows };
  }

  private validateRangeUpdate(
    spreadsheet: FakeSpreadsheet,
    update: SheetsTransportDataUpdate,
  ): void {
    const { parsed, rows } = this.resolveUpdateBounds(update);
    this.requireSheet(spreadsheet, parsed.sheetName);
    if (!parsed.hasColon) {
      return;
    }
    const maxRows =
      parsed.endRow === undefined
        ? undefined
        : parsed.endRow - parsed.startRow + 1;
    const maxColumns =
      parsed.endColumn === undefined
        ? undefined
        : parsed.endColumn - parsed.startColumn + 1;
    if (maxRows !== undefined && rows.length > maxRows) {
      throw new SheetsTransportError(
        `Requested write exceeds range rows for ${update.range}.`,
        400,
      );
    }
    if (
      maxColumns !== undefined &&
      rows.some(
        (row) =>
          row.length > maxColumns &&
          row
            .slice(maxColumns)
            .some((cell) => cell !== null && cell !== undefined),
      )
    ) {
      throw new SheetsTransportError(
        `Requested write exceeds range columns for ${update.range}.`,
        400,
      );
    }
  }

  private applyRangeUpdate(
    spreadsheet: FakeSpreadsheet,
    update: SheetsTransportDataUpdate,
  ): void {
    const { parsed, rows } = this.resolveUpdateBounds(update);
    const sheet = this.requireSheet(spreadsheet, parsed.sheetName);
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const sourceRow = rows[rowIndex] as readonly SheetInputCell[];
      const hasCommands = sourceRow.some(
        (cell) => cell !== null && cell !== undefined,
      );
      if (!hasCommands) {
        continue;
      }
      const targetRowIndex = parsed.startRow + rowIndex;
      while (sheet.values.length <= targetRowIndex) {
        sheet.values.push([]);
      }
      const targetRow = sheet.values[targetRowIndex] as SheetCellValue[];
      const requiredLength = parsed.startColumn + sourceRow.length;
      while (targetRow.length < requiredLength) {
        targetRow.push('');
      }
      for (
        let columnIndex = 0;
        columnIndex < sourceRow.length;
        columnIndex += 1
      ) {
        const value = sourceRow[columnIndex];
        if (value === null || value === undefined) {
          continue;
        }
        targetRow[parsed.startColumn + columnIndex] = value;
      }
    }
  }

  private requireSpreadsheet(spreadsheetId: string): FakeSpreadsheet {
    const spreadsheet = this.spreadsheets.get(spreadsheetId);
    if (spreadsheet === undefined) {
      throw new SheetsTransportError(
        `Spreadsheet not found: ${spreadsheetId}`,
        404,
      );
    }
    return spreadsheet;
  }

  private requireSheet(spreadsheet: FakeSpreadsheet, title: string): FakeSheet {
    const sheet = spreadsheet.sheets.get(title);
    if (sheet === undefined) {
      throw new SheetsTransportError(`Sheet not found: ${title}`, 400);
    }
    return sheet;
  }
}
