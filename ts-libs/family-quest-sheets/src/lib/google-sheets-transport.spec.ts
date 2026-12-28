import { GoogleSheetsHttpTransport } from './google-sheets-transport';

describe('GoogleSheetsHttpTransport binding', () => {
  it('rejects requests for a different spreadsheet before calling the provider', async () => {
    const fetchImpl = jest.fn();
    const transport = new GoogleSheetsHttpTransport({
      spreadsheetId: 'bound-sheet',
      environment: 'staging',
      fetchImpl: fetchImpl as typeof fetch,
      accessTokenFactory: async () => 'synthetic-token',
    });
    await expect(
      transport.batchGetValues('other-sheet', ['Members!A1:Z']),
    ).rejects.toThrow(/Spreadsheet binding mismatch/);
    await expect(
      transport.batchUpdateValues('other-sheet', []),
    ).rejects.toThrow(/Spreadsheet binding mismatch/);
    await expect(
      transport.appendValues('other-sheet', 'Requests!A1', [['row']]),
    ).rejects.toThrow(/Spreadsheet binding mismatch/);
    await expect(transport.getSpreadsheet('other-sheet')).rejects.toThrow(
      /Spreadsheet binding mismatch/,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
