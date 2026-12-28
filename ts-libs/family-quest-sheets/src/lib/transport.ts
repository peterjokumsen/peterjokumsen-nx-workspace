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

export interface SheetsAppendOptions {
  readonly valueInputOption?: 'RAW' | 'USER_ENTERED';
  readonly insertDataOption?: 'INSERT_ROWS' | 'OVERWRITE';
}

export interface GoogleSheetsTransport {
  readonly spreadsheetId?: string;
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
  appendValues(
    spreadsheetId: string,
    range: string,
    values: SheetInputValues,
    options?: SheetsAppendOptions,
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

function cloneValues(values: SheetValues): SheetCellValue[][] {
  return values.map((row) => [...row]);
}

function trimSheetValues(
  values: readonly (readonly SheetCellValue[])[],
): SheetCellValue[][] {
  const trimmedRows = values.map((row) => {
    const rowCopy = [...row];
    while (rowCopy.length > 0 && rowCopy[rowCopy.length - 1] === '') {
      rowCopy.pop();
    }
    return rowCopy;
  });
  while (
    trimmedRows.length > 0 &&
    (trimmedRows[trimmedRows.length - 1] as SheetCellValue[]).every(
      (cell) => cell === '',
    )
  ) {
    trimmedRows.pop();
  }
  return trimmedRows;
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

function isInputCell(value: SheetInputCell): value is SheetCellValue {
  if (typeof value === 'string' || typeof value === 'boolean') {
    return true;
  }
  return typeof value === 'number' && Number.isFinite(value);
}

function transpose(values: SheetInputValues): SheetInputCell[][] {
  const width = Math.max(0, ...values.map((row) => row.length));
  return Array.from({ length: width }, (_, column) =>
    values.map((row) => row[column]),
  );
}

function parseSheetAndRange(range: string): {
  readonly sheet: string;
  readonly headerOnly: boolean;
} {
  const separator = range.indexOf('!');
  if (separator === -1) {
    if (range === '') {
      throw new SheetsTransportError(`Invalid Sheets range: ${range}`, 400);
    }
    return { sheet: range, headerOnly: false };
  }
  const sheet = range.slice(0, separator);
  const cellRange = range.slice(separator + 1);
  if (sheet === '' || (cellRange !== '1:1' && !/^A\d+$/.test(cellRange))) {
    throw new SheetsTransportError(`Invalid Sheets range: ${range}`, 400);
  }
  return { sheet, headerOnly: cellRange === '1:1' };
}

/**
 * Lightweight deterministic fake of the Google Sheets values API. It models
 * range-scoped writes (null/undefined preserves cells, empty string clears
 * them), trailing-empty normalization on reads, and queued provider failures.
 */
export class FakeGoogleSheetsTransport implements GoogleSheetsTransport {
  readonly environment?: 'staging' | 'production';
  private readonly spreadsheets = new Map<string, FakeSpreadsheet>();
  private readonly failures: QueuedFailure[] = [];
  private readonly appendFailures: FakeFailureMode[] = [];

  constructor(
    readonly spreadsheetId = 'synthetic-family-quest-sheet',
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

  queueAppendValuesFailure(mode: FakeFailureMode): void {
    this.appendFailures.push(mode);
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
      const parsed = parseSheetAndRange(range);
      const sheet = this.requireSheet(spreadsheet, parsed.sheet);
      const values = parsed.headerOnly
        ? sheet.values.slice(0, 1)
        : sheet.values;
      const trimmed = trimSheetValues(cloneValues(values));
      return trimmed.length === 0
        ? { range, majorDimension: 'ROWS' }
        : { range, majorDimension: 'ROWS', values: trimmed };
    });
  }

  async batchUpdateValues(
    spreadsheetId: string,
    data: readonly SheetsTransportDataUpdate[],
    _valueInputOption: 'RAW' | 'USER_ENTERED' = 'RAW',
  ): Promise<void> {
    const spreadsheet = this.requireSpreadsheet(spreadsheetId);
    const failureIndex = this.failures.findIndex(
      (failure) => failure.match?.(data) ?? true,
    );
    const selectedFailure =
      failureIndex === -1
        ? undefined
        : this.failures.splice(failureIndex, 1)[0];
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

  async appendValues(
    spreadsheetId: string,
    range: string,
    values: SheetInputValues,
    _options: SheetsAppendOptions = {},
  ): Promise<void> {
    const spreadsheet = this.requireSpreadsheet(spreadsheetId);
    const parsed = parseSheetAndRange(range);
    if (parsed.headerOnly) {
      throw new SheetsTransportError(
        `Append cannot target header-only range ${range}.`,
        400,
      );
    }
    const sheet = this.requireSheet(spreadsheet, parsed.sheet);
    const failure = this.appendFailures.shift();
    if (failure === 'before') {
      throw new SheetsTransportError(
        'Synthetic Sheets append failed before apply.',
        503,
      );
    }
    const rows = values.map((row) => this.validateAppendRow(row));
    let appendIndex = sheet.values.length;
    while (
      appendIndex > 0 &&
      (sheet.values[appendIndex - 1] as SheetCellValue[]).every(
        (cell) => cell === '',
      )
    ) {
      appendIndex -= 1;
    }
    rows.forEach((row, rowIndex) => {
      while (sheet.values.length <= appendIndex + rowIndex) {
        sheet.values.push([]);
      }
      sheet.values[appendIndex + rowIndex] = row;
    });
    if (failure === 'after' || failure === 'partial') {
      throw new SheetsTransportError(
        'Synthetic Sheets append response was ambiguous.',
        503,
      );
    }
  }

  private validateAppendRow(row: readonly SheetInputCell[]): SheetCellValue[] {
    const validated: SheetCellValue[] = [];
    for (const cell of row) {
      if (cell === null || cell === undefined) {
        validated.push('');
        continue;
      }
      if (!isInputCell(cell)) {
        throw new SheetsTransportError(
          'Google Sheets values must be strings, finite numbers, booleans, null or omitted.',
          400,
        );
      }
      validated.push(cell);
    }
    return validated;
  }

  /** Test helper: copy of raw stored values for a sheet. */
  readSheet(title: string): SheetCellValue[][] {
    return cloneValues(
      this.requireSheet(this.requireSpreadsheet(this.spreadsheetId), title)
        .values,
    );
  }

  /** Test helper: overwrite raw values (simulates direct edits). */
  setSheetValues(title: string, values: SheetValues): void {
    const spreadsheet = this.requireSpreadsheet(this.spreadsheetId);
    const existing = spreadsheet.sheets.get(title);
    const sheet =
      existing ??
      (() => {
        const nextSheetId =
          Math.max(
            -1,
            ...[...spreadsheet.sheets.values()].map((entry) => entry.sheetId),
          ) + 1;
        const created: FakeSheet = { sheetId: nextSheetId, values: [] };
        spreadsheet.sheets.set(title, created);
        return created;
      })();
    sheet.values = cloneValues(values);
  }

  /** Test helper: remove a sheet to model missing schema states. */
  deleteSheet(title: string): void {
    this.requireSpreadsheet(this.spreadsheetId).sheets.delete(title);
  }

  private resolveWriteRows(
    update: SheetsTransportDataUpdate,
  ): readonly SheetInputCell[][] {
    if (update.majorDimension === 'COLUMNS') {
      return transpose(update.values);
    }
    return update.values.map((row) => [...row]);
  }

  private applyRangeUpdate(
    spreadsheet: FakeSpreadsheet,
    update: SheetsTransportDataUpdate,
  ): void {
    const parsed = parseSheetAndRange(update.range);
    if (parsed.headerOnly) {
      throw new SheetsTransportError(
        `Requested write targets header-only range ${update.range}.`,
        400,
      );
    }
    const sheet = this.requireSheet(spreadsheet, parsed.sheet);
    const rows = this.resolveWriteRows(update);
    if (!update.range.includes('!')) {
      this.replaceSheetValues(sheet, rows);
      return;
    }
    const cellRef = update.range.slice(update.range.indexOf('!') + 1);
    const startRow = Number.parseInt(cellRef.slice(1), 10) - 1;
    this.writeRowsAt(sheet, startRow, rows);
  }

  private replaceSheetValues(
    sheet: FakeSheet,
    rows: readonly (readonly SheetInputCell[])[],
  ): void {
    for (const row of rows) {
      if (!row.every((cell) => cell === null || cell === undefined)) {
        throw new SheetsTransportError(
          'Full-sheet synthetic writes require populated cells.',
          400,
        );
      }
    }
    sheet.values = rows.map(() => []);
  }

  private writeRowsAt(
    sheet: FakeSheet,
    startRow: number,
    rows: readonly (readonly SheetInputCell[])[],
  ): void {
    rows.forEach((sourceRow, rowIndex) => {
      sourceRow.forEach((value, columnIndex) => {
        if (value === null || value === undefined) {
          return;
        }
        if (!isInputCell(value)) {
          throw new SheetsTransportError(
            'Google Sheets values must be strings, finite numbers, booleans, null or omitted.',
            400,
          );
        }
        this.setCell(sheet, startRow + rowIndex, columnIndex, value);
      });
    });
  }

  private setCell(
    sheet: FakeSheet,
    rowIndex: number,
    columnIndex: number,
    value: SheetCellValue,
  ): void {
    while (sheet.values.length <= rowIndex) {
      sheet.values.push([]);
    }
    const targetRow = sheet.values[rowIndex] as SheetCellValue[];
    while (targetRow.length <= columnIndex) {
      targetRow.push('');
    }
    targetRow[columnIndex] = value;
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
