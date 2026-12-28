import { generateKeyPairSync } from 'node:crypto';
import {
  GoogleCredentialError,
  exchangeServiceAccountToken,
  readGoogleServiceAccountFromEnv,
  resolveGoogleServiceAccountJson,
  signServiceAccountJwt,
} from './google-auth';
import {
  FakeGoogleDriveTransport,
  GoogleDriveHttpTransport,
  createGoogleDriveTransport,
} from './google-drive-transport';
import {
  GoogleSheetsHttpTransport,
  createGoogleSheetsTransport,
} from './google-sheets-transport';

function serviceAccount(): {
  readonly clientEmail: string;
  readonly privateKey: string;
  readonly projectId: string;
} {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return {
    clientEmail: 'synthetic@example.iam.gserviceaccount.com',
    privateKey,
    projectId: 'synthetic-project',
  };
}

describe('Google credentials and token helpers', () => {
  it('parses environment-bound service-account JSON without leaking details', () => {
    const account = serviceAccount();
    const raw = JSON.stringify({
      type: 'service_account',
      client_email: account.clientEmail,
      private_key: account.privateKey,
      project_id: account.projectId,
    });
    expect(resolveGoogleServiceAccountJson(raw, 'staging', 'staging')).toEqual(
      account,
    );
    expect(() =>
      resolveGoogleServiceAccountJson(raw, 'production', 'staging'),
    ).toThrow(GoogleCredentialError);
    expect(() =>
      resolveGoogleServiceAccountJson(undefined, 'staging', 'staging'),
    ).toThrow(GoogleCredentialError);
    expect(() =>
      resolveGoogleServiceAccountJson('{not json', 'staging', 'staging'),
    ).toThrow(GoogleCredentialError);
    expect(() =>
      resolveGoogleServiceAccountJson('[]', 'staging', 'staging'),
    ).toThrow(GoogleCredentialError);
    expect(() =>
      resolveGoogleServiceAccountJson('{}', 'staging', 'staging'),
    ).toThrow(GoogleCredentialError);
    expect(() =>
      resolveGoogleServiceAccountJson(
        JSON.stringify({ client_email: 'a', private_key: ' ' }),
        'staging',
        'staging',
      ),
    ).toThrow(GoogleCredentialError);
    expect(
      resolveGoogleServiceAccountJson(
        JSON.stringify({ client_email: 'a', private_key: 'key' }),
        'staging',
        'staging',
      ),
    ).toMatchObject({ clientEmail: 'a', projectId: undefined });

    const previousJson = process.env['GOOGLE_SERVICE_ACCOUNT_JSON'];
    const previousEnv = process.env['GOOGLE_SERVICE_ACCOUNT_ENV'];
    try {
      process.env['GOOGLE_SERVICE_ACCOUNT_JSON'] = raw;
      process.env['GOOGLE_SERVICE_ACCOUNT_ENV'] = 'staging';
      expect(readGoogleServiceAccountFromEnv('staging')).toEqual(account);
      process.env['GOOGLE_SERVICE_ACCOUNT_ENV'] = 'production';
      expect(() => readGoogleServiceAccountFromEnv('staging')).toThrow(
        GoogleCredentialError,
      );
    } finally {
      if (previousJson === undefined) {
        delete process.env['GOOGLE_SERVICE_ACCOUNT_JSON'];
      } else {
        process.env['GOOGLE_SERVICE_ACCOUNT_JSON'] = previousJson;
      }
      if (previousEnv === undefined) {
        delete process.env['GOOGLE_SERVICE_ACCOUNT_ENV'];
      } else {
        process.env['GOOGLE_SERVICE_ACCOUNT_ENV'] = previousEnv;
      }
    }
  });

  it('signs service-account JWTs and exchanges them for access tokens', async () => {
    const account = serviceAccount();
    const jwt = signServiceAccountJwt(account, 'scope-a', 'https://audience');
    const [, payload] = jwt.split('.');
    const claims = JSON.parse(
      Buffer.from(payload as string, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    expect(claims).toMatchObject({
      iss: account.clientEmail,
      scope: 'scope-a',
      aud: 'https://audience',
    });
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      json: async () => ({ access_token: 'synthetic-token' }),
    })) as unknown as typeof fetch;
    await expect(exchangeServiceAccountToken(jwt, fetchImpl)).resolves.toBe(
      'synthetic-token',
    );
    const failing = jest.fn(async () => ({
      ok: false,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    await expect(exchangeServiceAccountToken(jwt, failing)).rejects.toThrow(
      GoogleCredentialError,
    );
    const malformed = jest.fn(async () => ({
      ok: true,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    await expect(exchangeServiceAccountToken(jwt, malformed)).rejects.toThrow(
      GoogleCredentialError,
    );
  });
});

describe('Google Drive transport', () => {
  it('supports HTTP metadata, listing, content and byte reads with failure handling', async () => {
    const metadata = {
      id: 'file-1',
      name: 'cover.png',
      mimeType: 'image/png',
      parents: ['folder-1'],
      trashed: false,
    };
    const fetchImpl = jest.fn(async (url: string) => {
      if (url.includes('alt=media')) {
        return {
          ok: true,
          text: async () => 'content',
          arrayBuffer: async () => new TextEncoder().encode('bytes').buffer,
        };
      }
      if (url.includes('/files?') || url.includes("'/folder-1'")) {
        return { ok: true, json: async () => ({ files: [metadata] }) };
      }
      return { ok: true, json: async () => metadata };
    }) as unknown as typeof fetch;
    const transport = new GoogleDriveHttpTransport({
      environment: 'staging',
      fetchImpl,
      accessTokenFactory: async () => 'token',
    });
    await expect(transport.listFiles('folder-1')).resolves.toEqual([metadata]);
    await expect(transport.getFileMetadata('file-1')).resolves.toEqual(
      metadata,
    );
    await expect(transport.getFileContent('file-1')).resolves.toBe('content');
    await expect(transport.getFileBytes('file-1')).resolves.toHaveLength(5);
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('%27folder-1%27+in+parents'),
      expect.objectContaining({
        headers: { Authorization: 'Bearer token' },
      }),
    );

    const emptyList = new GoogleDriveHttpTransport({
      environment: 'staging',
      fetchImpl: (async () => ({
        ok: true,
        json: async () => ({}),
      })) as unknown as typeof fetch,
    });
    await expect(emptyList.listFiles('folder')).rejects.toThrow(
      /access token factory not configured/,
    );
    const failing = new GoogleDriveHttpTransport({
      environment: 'staging',
      fetchImpl: (async () => ({
        ok: false,
        status: 404,
      })) as unknown as typeof fetch,
      accessTokenFactory: async () => 'token',
    });
    await expect(failing.getFileMetadata('missing')).rejects.toThrow(
      /Drive request failed: 404/,
    );
    expect(createGoogleDriveTransport).toBeDefined();
  });

  it('implements a deterministic fake Drive transport', async () => {
    const drive = new FakeGoogleDriveTransport('staging');
    drive.setFile(
      { id: 'file-1', name: 'a.txt', mimeType: 'text/plain', parents: ['f'] },
      'hello',
    );
    drive.setFile(
      { id: 'file-2', name: 'b.bin', mimeType: 'application/octet-stream' },
      new Uint8Array([1, 2, 3]),
    );
    await expect(drive.listFiles('f')).resolves.toEqual([
      { id: 'file-1', name: 'a.txt', mimeType: 'text/plain', parents: ['f'] },
    ]);
    await expect(drive.getFileMetadata('file-2')).resolves.toMatchObject({
      id: 'file-2',
    });
    await expect(drive.getFileContent('file-1')).resolves.toBe('hello');
    await expect(drive.getFileBytes('file-2')).resolves.toEqual(
      new Uint8Array([1, 2, 3]),
    );
    drive.deleteFile('file-1');
    await expect(drive.getFileMetadata('file-1')).rejects.toThrow(/not found/);
    await expect(drive.getFileContent('file-1')).rejects.toThrow(/not found/);
    await expect(drive.getFileBytes('file-1')).rejects.toThrow(/not found/);
  });
});

describe('Google Sheets transport', () => {
  it('reads metadata and values, writes values and fails closed on provider errors', async () => {
    const fetchImpl = jest.fn(async (url: string) => {
      if (url.includes('/values:batchGet')) {
        return {
          ok: true,
          json: async () => ({
            valueRanges: [{ range: 'Meta', values: [['key', 'value']] }],
          }),
        };
      }
      if (url.includes('/values:batchUpdate') || url.includes(':append')) {
        return { ok: true, json: async () => ({}) };
      }
      return {
        ok: true,
        json: async () => ({
          spreadsheetId: 'sheet-1',
          title: 'Synthetic',
          sheets: [],
        }),
      };
    }) as unknown as typeof fetch;
    const transport = new GoogleSheetsHttpTransport({
      spreadsheetId: 'sheet-1',
      environment: 'staging',
      fetchImpl,
      accessTokenFactory: async () => 'token',
    });
    await expect(transport.getSpreadsheet('sheet-1')).resolves.toMatchObject({
      spreadsheetId: 'sheet-1',
    });
    await expect(
      transport.batchGetValues('sheet-1', ['Meta', 'Requests']),
    ).resolves.toEqual([{ range: 'Meta', values: [['key', 'value']] }]);
    await expect(
      transport.batchUpdateValues('sheet-1', [
        { range: 'Requests!A1', values: [['a']] },
      ]),
    ).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('/sheet-1/values:batchUpdate'),
      expect.objectContaining({ method: 'POST' }),
    );
    await expect(
      transport.appendValues('sheet-1', 'Requests!A1', [['a', 'b']], {
        valueInputOption: 'RAW',
        insertDataOption: 'INSERT_ROWS',
      }),
    ).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining(
        '/sheet-1/values/Requests!A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS',
      ),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          majorDimension: 'ROWS',
          values: [['a', 'b']],
        }),
      }),
    );
    const failing = new GoogleSheetsHttpTransport({
      spreadsheetId: 'sheet-1',
      environment: 'staging',
      fetchImpl: (async () => ({
        ok: false,
        status: 403,
      })) as unknown as typeof fetch,
      accessTokenFactory: async () => 'token',
    });
    await expect(failing.getSpreadsheet('sheet-1')).rejects.toThrow(
      /Google Sheets request failed: 403/,
    );
    expect(
      () =>
        new GoogleSheetsHttpTransport({
          spreadsheetId: 'sheet-1',
          environment: 'staging',
          fetchImpl: fetchImpl as typeof fetch,
        }),
    ).toThrow();
    expect(createGoogleSheetsTransport).toBeDefined();
  });
});
