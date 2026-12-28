import { GoogleSheetsHttpTransport } from './google-sheets-transport';
import { createInMemoryWriteSerializer } from './serializer';
import { FakeGoogleSheetsTransport, SheetsTransportError } from './transport';

const sheetId = 'synthetic-sheet-id';

describe('FakeGoogleSheetsTransport', () => {
  it('provides deterministic default spreadsheet identifiers', async () => {
    const transport = new FakeGoogleSheetsTransport();
    await expect(
      transport.getSpreadsheet('synthetic-family-quest-sheet'),
    ).resolves.toMatchObject({ title: 'Family Quest Synthetic' });
  });

  it('models spreadsheet metadata, batch reads and updates', async () => {
    const transport = new FakeGoogleSheetsTransport(sheetId, 'Synthetic Title');
    const initial = await transport.getSpreadsheet(sheetId);
    expect(initial).toMatchObject({
      spreadsheetId: sheetId,
      title: 'Synthetic Title',
    });
    expect(initial.sheets).toEqual([]);

    transport.setSheetValues('Members', [
      ['id', 'name'],
      ['member-a', 'A'],
    ]);
    const metadata = await transport.getSpreadsheet(sheetId);
    expect(metadata.sheets).toEqual([
      {
        properties: {
          sheetId: 0,
          title: 'Members',
          gridProperties: { rowCount: 2, columnCount: 2 },
        },
      },
    ]);
    const read = await transport.batchGetValues(
      sheetId,
      ['Members!A1:Z', 'Empty!A1:Z'].slice(0, 1),
    );
    expect(read).toEqual([
      {
        range: 'Members!A1:Z',
        majorDimension: 'ROWS',
        values: [
          ['id', 'name'],
          ['member-a', 'A'],
        ],
      },
    ]);
    const copy = read[0]?.values;
    if (copy) {
      (copy[0] as string[])[0] = 'mutated';
    }
    expect(transport.readSheet('Members')[0]).toEqual(['id', 'name']);

    await transport.batchUpdateValues(sheetId, [
      {
        range: 'Members!A1',
        majorDimension: 'ROWS',
        values: [['id', 'name']],
      },
    ]);
    expect(transport.readSheet('Members')).toEqual([
      ['id', 'name'],
      ['member-a', 'A'],
    ]);

    transport.setSheetValues('Empty', []);
    const emptyRead = await transport.batchGetValues(sheetId, ['Empty!A1:Z']);
    expect(emptyRead).toEqual([
      { range: 'Empty!A1:Z', majorDimension: 'ROWS' },
    ]);

    await transport.batchUpdateSpreadsheet(sheetId, [
      { addSheet: { properties: { title: 'Added' } } },
      { addSheet: { properties: { title: 'Pinned', sheetId: 7 } } },
    ]);
    const afterAdd = await transport.getSpreadsheet(sheetId);
    expect(afterAdd.sheets.map((sheet) => sheet.properties)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Added' }),
        expect.objectContaining({ title: 'Pinned', sheetId: 7 }),
      ]),
    );
    transport.deleteSheet('Pinned');
    expect(
      (await transport.getSpreadsheet(sheetId)).sheets.some(
        (sheet) => sheet.properties.title === 'Pinned',
      ),
    ).toBe(false);
  });

  it('rejects invalid spreadsheets, sheets and update requests', async () => {
    const transport = new FakeGoogleSheetsTransport(sheetId);
    await expect(transport.getSpreadsheet('other')).rejects.toThrow(
      SheetsTransportError,
    );
    await expect(
      transport.batchGetValues(sheetId, ['Missing!A1:Z']),
    ).rejects.toThrow(/Sheet not found/);
    await expect(
      transport.batchUpdateValues(sheetId, [
        { range: 'Missing!A1', values: [['x']] },
      ]),
    ).rejects.toThrow(/Sheet not found/);
    await expect(
      transport.batchUpdateSpreadsheet(sheetId, [{}]),
    ).rejects.toThrow(/Unsupported/);
    transport.setSheetValues('Members', [['id']]);
    await expect(
      transport.batchUpdateSpreadsheet(sheetId, [
        { addSheet: { properties: { title: 'Members' } } },
      ]),
    ).rejects.toThrow(/already exists/);
    expect(() => transport.readSheet('Missing')).toThrow(SheetsTransportError);
    await expect(
      transport.batchUpdateValues(sheetId, [
        { range: 'Members!1A', values: [['x']] },
      ]),
    ).rejects.toThrow(/Invalid Google Sheets range/);
    await transport.batchUpdateValues(sheetId, [
      { range: 'Members', values: [['range-without-row']] },
    ]);
    expect(transport.readSheet('Members')).toEqual([['range-without-row']]);
    await transport.batchUpdateValues(sheetId, [
      { range: 'Members!A', values: [['no-row-number']] },
    ]);
    expect(transport.readSheet('Members')).toEqual([['no-row-number']]);
    transport.setSheetValues('Sparse', [['id', 'name']]);
    await transport.batchUpdateValues(sheetId, [
      {
        range: 'Sparse!A2',
        values: [['sparse', undefined]] as unknown as string[][],
      },
    ]);
    expect(transport.readSheet('Sparse')).toEqual([
      ['id', 'name'],
      ['sparse', ''],
    ]);
    const error = new SheetsTransportError('custom');
    expect(error.status).toBe(500);
  });

  it('models A1 range boundaries, native value types and trailing-empty normalization', async () => {
    const transport = new FakeGoogleSheetsTransport(sheetId);
    transport.setSheetValues('Data', [
      ['id', 'flag', 'count', '', ''],
      ['row-1', true, 7, '', ''],
      ['row-2', false, 0, '', ''],
    ]);

    const bounded = await transport.batchGetValues(sheetId, [
      'Data!A1:C2',
      'Data!B2:C3',
      'Data!1:1',
      'Data!A:A',
      'Data',
    ]);
    expect(bounded[0]).toEqual({
      range: 'Data!A1:C2',
      majorDimension: 'ROWS',
      values: [
        ['id', 'flag', 'count'],
        ['row-1', true, 7],
      ],
    });
    expect(bounded[1]).toEqual({
      range: 'Data!B2:C3',
      majorDimension: 'ROWS',
      values: [
        [true, 7],
        [false, 0],
      ],
    });
    expect(bounded[2]?.values).toEqual([['id', 'flag', 'count']]);
    expect(bounded[3]?.values).toEqual([['id'], ['row-1'], ['row-2']]);
    expect(bounded[4]?.values).toEqual([
      ['id', 'flag', 'count'],
      ['row-1', true, 7],
      ['row-2', false, 0],
    ]);
    expect(await transport.batchGetValues(sheetId, ['Data!A5:C6'])).toEqual([
      { range: 'Data!A5:C6', majorDimension: 'ROWS' },
    ]);

    transport.setSheetValues('Native', [
      ['bool', 'int', 'text'],
      [true, 42, 'hello'],
      [false, 0, ''],
      ['', '', ''],
    ]);
    expect(await transport.batchGetValues(sheetId, ['Native'])).toEqual([
      {
        range: 'Native',
        majorDimension: 'ROWS',
        values: [
          ['bool', 'int', 'text'],
          [true, 42, 'hello'],
          [false, 0],
        ],
      },
    ]);
  });

  it('writes range-scoped updates preserving omitted values and clearing explicit blanks', async () => {
    const transport = new FakeGoogleSheetsTransport(sheetId);
    transport.setSheetValues('Data', [
      ['a', 'b', 'c'],
      ['d', 'e', 'f'],
      ['g', 'h', 'i'],
    ]);

    await transport.batchUpdateValues(sheetId, [
      {
        range: 'Data!A2:B3',
        majorDimension: 'ROWS',
        values: [
          ['changed', null],
          [undefined, 'updated'],
        ],
      },
    ]);
    expect(transport.readSheet('Data')).toEqual([
      ['a', 'b', 'c'],
      ['changed', 'e', 'f'],
      ['g', 'updated', 'i'],
    ]);

    await transport.batchUpdateValues(sheetId, [
      {
        range: 'Data!B1',
        majorDimension: 'ROWS',
        values: [['']],
      },
    ]);
    expect(transport.readSheet('Data')[0]).toEqual(['a', '', 'c']);

    await expect(
      transport.batchUpdateValues(sheetId, [
        {
          range: 'Data!A1:B1',
          majorDimension: 'ROWS',
          values: [['one', 'two', 'three']],
        },
      ]),
    ).rejects.toThrow(/exceeds range columns/);

    await transport.batchUpdateValues(sheetId, [
      {
        range: 'Data!A1',
        majorDimension: 'ROWS',
        values: [['']],
      },
    ]);
    expect(await transport.batchGetValues(sheetId, ['Data!A1:Z'])).toEqual([
      {
        range: 'Data!A1:Z',
        majorDimension: 'ROWS',
        values: [
          ['', '', 'c'],
          ['changed', 'e', 'f'],
          ['g', 'updated', 'i'],
        ],
      },
    ]);
    expect(transport.readSheet('Data')[0]).toEqual(['', '', 'c']);

    await transport.batchUpdateValues(sheetId, [
      {
        range: 'Data!A1',
        majorDimension: 'COLUMNS',
        values: [['x', 'y'], ['z']],
      },
    ]);
    expect(transport.readSheet('Data').slice(0, 2)).toEqual([
      ['x', 'z', 'c'],
      ['y', 'e', 'f'],
    ]);

    await transport.batchUpdateValues(sheetId, [
      {
        range: 'Data!A1:C3',
        majorDimension: 'ROWS',
        values: [
          ['n1', 'n2', 'n3'],
          ['', '', ''],
          ['', '', ''],
        ],
      },
    ]);
    expect(transport.readSheet('Data')).toEqual([
      ['n1', 'n2', 'n3'],
      ['', '', ''],
      ['', '', ''],
    ]);
    expect(await transport.batchGetValues(sheetId, ['Data'])).toEqual([
      {
        range: 'Data',
        majorDimension: 'ROWS',
        values: [['n1', 'n2', 'n3']],
      },
    ]);

    await transport.batchUpdateSpreadsheet(sheetId, [
      { addSheet: { properties: { title: 'Temp' } } },
      { addSheet: { properties: { title: 'Keep' } } },
    ]);
    const metadata = await transport.getSpreadsheet(sheetId);
    const tempId = metadata.sheets.find(
      (sheet) => sheet.properties.title === 'Temp',
    )?.properties.sheetId;
    expect(tempId).toBeDefined();
    await transport.batchUpdateSpreadsheet(sheetId, [
      { deleteSheet: { sheetId: tempId as number } },
    ]);
    expect(
      (await transport.getSpreadsheet(sheetId)).sheets.map(
        (sheet) => sheet.properties.title,
      ),
    ).toEqual(['Data', 'Keep']);
    await expect(
      transport.batchUpdateSpreadsheet(sheetId, [
        { deleteSheet: { sheetId: tempId as number } },
      ]),
    ).rejects.toThrow(/Sheet id not found/);
  });

  it('encodes multiple batchGet ranges as repeated HTTP query parameters', async () => {
    const urls: string[] = [];
    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return {
        ok: true,
        json: async () => ({
          valueRanges: [
            {
              range: 'Members!A1:B1',
              majorDimension: 'ROWS',
              values: [['id', 'name']],
            },
            {
              range: 'Quests!A1:C2',
              majorDimension: 'ROWS',
              values: [['id', 'title', 'status']],
            },
          ],
        }),
      } as Response;
    });
    const transport = new GoogleSheetsHttpTransport({
      spreadsheetId: 'synthetic-sheet-id',
      environment: 'staging',
      fetchImpl: fetchImpl as typeof fetch,
      accessTokenFactory: async () => 'synthetic-token',
    });
    await transport.batchGetValues('synthetic-sheet-id', [
      'Members!A1:B1',
      'Quests!A1:C2',
    ]);
    const url = new URL(urls[0] as string);
    expect(url.searchParams.getAll('ranges')).toEqual([
      'Members!A1:B1',
      'Quests!A1:C2',
    ]);
    expect(url.searchParams.get('ranges')).not.toContain(',');
    expect(url.searchParams.get('valueRenderOption')).toBe('UNFORMATTED_VALUE');
  });

  it('supports queued before, partial and after write failures', async () => {
    const transport = new FakeGoogleSheetsTransport(sheetId);
    transport.setSheetValues('First', [['h']]);
    transport.setSheetValues('Second', [['h']]);

    transport.queueBatchUpdateValuesFailure('before');
    await expect(
      transport.batchUpdateValues(sheetId, [
        { range: 'First!A1', values: [['one']] },
      ]),
    ).rejects.toThrow(/failed before apply/);
    expect(transport.readSheet('First')).toEqual([['h']]);

    transport.queueBatchUpdateValuesFailure('partial', { applyCount: 1 });
    await expect(
      transport.batchUpdateValues(sheetId, [
        { range: 'First!A1', values: [['partial-one']] },
        { range: 'Second!A1', values: [['partial-two']] },
      ]),
    ).rejects.toThrow(/ambiguous/);
    expect(transport.readSheet('First')).toEqual([['partial-one']]);
    expect(transport.readSheet('Second')).toEqual([['h']]);

    transport.queueBatchUpdateValuesFailure('after');
    await expect(
      transport.batchUpdateValues(sheetId, [
        { range: 'First!A1', values: [['after-one']] },
        { range: 'Second!A1', values: [['after-two']] },
      ]),
    ).rejects.toThrow(/ambiguous/);
    expect(transport.readSheet('First')).toEqual([['after-one']]);
    expect(transport.readSheet('Second')).toEqual([['after-two']]);

    transport.queueBatchUpdateValuesFailure('partial', {
      match: (data) => data[0]?.range === 'Second!A1',
    });
    await transport.batchUpdateValues(sheetId, [
      { range: 'First!A1', values: [['unmatched']] },
    ]);
    expect(transport.readSheet('First')).toEqual([['unmatched']]);
    await expect(
      transport.batchUpdateValues(sheetId, [
        { range: 'Second!A1', values: [['matched']] },
      ]),
    ).rejects.toThrow(/ambiguous/);
  });
});

describe('createInMemoryWriteSerializer', () => {
  it('serializes overlapping operations and releases the queue on rejection', async () => {
    const serializer = createInMemoryWriteSerializer();
    const events: string[] = [];
    let releaseFirst!: () => void;
    const first = serializer.runExclusive(async () => {
      events.push('first-start');
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      events.push('first-end');
      return 1;
    });
    const second = serializer.runExclusive(async () => {
      events.push('second-start');
      return 2;
    });
    await Promise.resolve();
    expect(events).toEqual(['first-start']);
    releaseFirst();
    await expect(first).resolves.toBe(1);
    await expect(second).resolves.toBe(2);
    expect(events).toEqual(['first-start', 'first-end', 'second-start']);

    await expect(
      serializer.runExclusive(async () => {
        throw new Error('synthetic failure');
      }),
    ).rejects.toThrow('synthetic failure');
    await expect(
      serializer.runExclusive(async () => 'after-failure'),
    ).resolves.toBe('after-failure');
  });
});
