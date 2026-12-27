export type SheetValues = readonly (readonly string[])[];

export interface SheetsTransportValueRange {
  readonly range: string;
  readonly majorDimension?: 'ROWS';
  readonly values?: SheetValues;
}

export interface SheetsTransportDataUpdate {
  readonly range: string;
  readonly majorDimension?: 'ROWS';
  readonly values: SheetValues;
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
  readonly properties?: { readonly title?: string };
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
  values: string[][];
}

interface FakeSpreadsheet {
  readonly title: string;
  readonly sheets: Map<string, FakeSheet>;
}

function cloneValues(values: SheetValues): string[][] {
  return values.map((row) => [...row]);
}

function rangeSheetName(range: string): string {
  return range.split('!')[0] as string;
}

function columnToIndex(column: string): number {
  let index = 0;
  for (const character of column.toUpperCase()) {
    index = index * 26 + ((character.codePointAt(0) as number) - 64);
  }
  return index - 1;
}

function parseRangeStart(range: string): {
  readonly row: number;
  readonly column: number;
} {
  const cellPart = range.includes('!') ? (range.split('!')[1] as string) : 'A1';
  const match = /^([A-Za-z]+)(\d+)?/.exec(cellPart);
  if (match === null) {
    throw new SheetsTransportError(
      `Invalid Google Sheets range: ${range}`,
      400,
    );
  }
  const row = match[2] === undefined ? 0 : Number.parseInt(match[2], 10) - 1;
  return { row, column: columnToIndex(match[1]) };
}

function trimSheetValues(values: string[][]): string[][] {
  const trimmedRows = values.map((row) => {
    let end = row.length;
    while (end > 0 && row[end - 1] === '') {
      end -= 1;
    }
    return row.slice(0, end);
  });
  let lastRow = trimmedRows.length;
  while (lastRow > 0 && trimmedRows[lastRow - 1].every((cell) => cell === '')) {
    lastRow -= 1;
  }
  return trimmedRows.slice(0, lastRow);
}

/**
 * Deterministic fake Google Sheets provider used to exercise realistic API
 * request/response shapes without network or credentials. Writes accept whole
 * sheet ranges and can be configured to fail before, during (partial) or after
 * applying data to model ambiguous retries and partial writes.
 */
export class FakeGoogleSheetsTransport implements GoogleSheetsTransport {
  private readonly spreadsheets = new Map<string, FakeSpreadsheet>();
  private readonly failures: QueuedFailure[] = [];

  constructor(
    private readonly spreadsheetId = 'synthetic-family-quest-sheet',
    private readonly spreadsheetTitle = 'Family Quest Synthetic',
  ) {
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
      properties: { title: spreadsheet.title },
      sheets: [...spreadsheet.sheets.entries()].map(([title, sheet]) => ({
        properties: {
          sheetId: sheet.sheetId,
          title,
          gridProperties: {
            rowCount: Math.max(1, sheet.values.length),
            columnCount: Math.max(1, ...sheet.values.map((row) => row.length)),
          },
        },
      })),
    };
  }

  async batchGetValues(
    spreadsheetId: string,
    ranges: readonly string[],
  ): Promise<readonly SheetsTransportValueRange[]> {
    const spreadsheet = this.requireSpreadsheet(spreadsheetId);
    return ranges.map((range) => {
      const sheet = this.requireSheet(spreadsheet, rangeSheetName(range));
      const trimmed = trimSheetValues(sheet.values);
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
      if (request.addSheet === undefined) {
        throw new SheetsTransportError(
          'Unsupported synthetic spreadsheet update request.',
          400,
        );
      }
      const { title, sheetId } = request.addSheet.properties;
      if (spreadsheet.sheets.has(title)) {
        throw new SheetsTransportError(`Sheet already exists: ${title}`, 400);
      }
      const nextSheetId = Math.max(
        -1,
        ...[...spreadsheet.sheets.values()].map((sheet) => sheet.sheetId),
      );
      spreadsheet.sheets.set(title, {
        sheetId: sheetId ?? nextSheetId + 1,
        values: [],
      });
    }
  }

  /** Test helper: copy of raw stored values for a sheet. */
  readSheet(title: string): string[][] {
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

  private applyRangeUpdate(
    spreadsheet: FakeSpreadsheet,
    update: SheetsTransportDataUpdate,
  ): void {
    const sheet = this.requireSheet(spreadsheet, rangeSheetName(update.range));
    const { row: startRow, column: startColumn } = parseRangeStart(
      update.range,
    );
    const values = update.values;
    let maxRow = sheet.values.length;
    for (let rowIndex = 0; rowIndex < values.length; rowIndex += 1) {
      const sourceRow = values[rowIndex] as readonly string[];
      const targetRowIndex = startRow + rowIndex;
      while (sheet.values.length <= targetRowIndex) {
        sheet.values.push([]);
      }
      const targetRow = sheet.values[targetRowIndex] as string[];
      let maxColumn = targetRow.length;
      for (
        let columnIndex = 0;
        columnIndex < sourceRow.length;
        columnIndex += 1
      ) {
        maxColumn = Math.max(maxColumn, startColumn + columnIndex + 1);
      }
      while (targetRow.length < maxColumn) {
        targetRow.push('');
      }
      for (
        let columnIndex = 0;
        columnIndex < sourceRow.length;
        columnIndex += 1
      ) {
        const value = sourceRow[columnIndex];
        if (value !== undefined) {
          targetRow[startColumn + columnIndex] = value;
        }
      }
      maxRow = Math.max(maxRow, targetRowIndex + 1);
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
