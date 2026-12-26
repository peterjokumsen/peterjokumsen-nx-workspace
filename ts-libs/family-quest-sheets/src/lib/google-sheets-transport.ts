import type {
  BatchUpdateSpreadsheetRequest,
  GoogleSheetsTransport,
  SpreadsheetMetadata,
  SheetsTransportValueRange,
  SheetsTransportDataUpdate,
} from './transport';
import { SheetsTransportError } from './transport';
import { readGoogleServiceAccountFromEnv } from './google-auth';

export interface GoogleSheetsTransportOptions {
  readonly spreadsheetId: string;
  readonly environment: 'staging' | 'production';
  readonly fetchImpl?: typeof fetch;
  readonly accessTokenFactory?: () => Promise<string>;
}

export class GoogleSheetsHttpTransport implements GoogleSheetsTransport {
  private readonly spreadsheetId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly accessTokenFactory: () => Promise<string>;

  constructor(options: GoogleSheetsTransportOptions) {
    this.spreadsheetId = options.spreadsheetId;
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (options.accessTokenFactory) {
      this.accessTokenFactory = options.accessTokenFactory;
    } else {
      const account = readGoogleServiceAccountFromEnv(options.environment);
      this.accessTokenFactory = async () => {
        // Minimal JWT exchange is intentionally not implemented offline; real
        // token exchange requires a crypto/JWT dependency. Tests inject a
        // factory. Production wiring must provide one.
        void account;
        throw new SheetsTransportError('Google access token factory not configured', 500);
      };
    }
  }

  private async request(path: string, init?: RequestInit): Promise<Response> {
    const token = await this.accessTokenFactory();
    const response = await this.fetchImpl(`https://sheets.googleapis.com/v4/spreadsheets${path}`, {
      ...init,
      headers: {
        ...(init?.headers ?? {}),
        Authorization: `Bearer ${token}`,
      },
    });
    if (!response.ok) {
      throw new SheetsTransportError(`Google Sheets request failed: ${response.status}`, 500);
    }
    return response;
  }

  async getSpreadsheet(spreadsheetId: string): Promise<SpreadsheetMetadata> {
    const response = await this.request(`/${spreadsheetId}?fields=spreadsheetId,properties.title,sheets.properties`);
    return (await response.json()) as SpreadsheetMetadata;
  }

  async batchGetValues(
    spreadsheetId: string,
    ranges: readonly string[],
  ): Promise<readonly SheetsTransportValueRange[]> {
    const params = new URLSearchParams({ ranges: ranges.join(',') });
    const response = await this.request(`/${spreadsheetId}/values:batchGet?${params.toString()}`);
    const body = (await response.json()) as { valueRanges?: SheetsTransportValueRange[] };
    return body.valueRanges ?? [];
  }

  async batchUpdateValues(
    spreadsheetId: string,
    data: readonly SheetsTransportDataUpdate[],
    valueInputOption: 'RAW' | 'USER_ENTERED' = 'RAW',
  ): Promise<void> {
    await this.request(`/${spreadsheetId}/values:batchUpdate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ valueInputOption, data }),
    });
  }

  async batchUpdateSpreadsheet(
    spreadsheetId: string,
    requests: readonly BatchUpdateSpreadsheetRequest[],
  ): Promise<void> {
    await this.request(`/${spreadsheetId}:batchUpdate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests }),
    });
  }
}

export function createGoogleSheetsTransport(
  options: GoogleSheetsTransportOptions,
): GoogleSheetsTransport {
  return new GoogleSheetsHttpTransport(options);
}
