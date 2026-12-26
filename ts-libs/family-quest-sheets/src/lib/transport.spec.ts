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
