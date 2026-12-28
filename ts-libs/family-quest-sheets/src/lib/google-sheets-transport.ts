import { readGoogleServiceAccountFromEnv } from './google-auth';
import type {
  BatchUpdateSpreadsheetRequest,
  GoogleSheetsTransport,
  SheetsTransportDataUpdate,
  SheetsTransportValueRange,
  SpreadsheetMetadata,
} from './transport';
import { SheetsTransportError } from './transport';

export interface GoogleSheetsTransportOptions {
  readonly spreadsheetId: string;
  readonly environment: 'staging' | 'production';
  readonly fetchImpl?: typeof fetch;
  readonly accessTokenFactory?: () => Promise<string>;
}

export class GoogleSheetsHttpTransport implements GoogleSheetsTransport {
  readonly environment: 'staging' | 'production';
  private readonly spreadsheetId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly accessTokenFactory: () => Promise<string>;

  constructor(options: GoogleSheetsTransportOptions) {
    this.environment = options.environment;
    this.spreadsheetId = options.spreadsheetId;
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (options.accessTokenFactory) {
      this.accessTokenFactory = options.accessTokenFactory;
    } else {
      const account = readGoogleServiceAccountFromEnv(options.environment);
      const fetchImpl = this.fetchImpl;
      this.accessTokenFactory = async () => {
        const { signServiceAccountJwt, exchangeServiceAccountToken } =
          await import('./google-auth');
        const jwt = signServiceAccountJwt(
          account,
          'https://www.googleapis.com/auth/spreadsheets',
        );
        return exchangeServiceAccountToken(jwt, fetchImpl);
      };
    }
  }

  private async request(path: string, init?: RequestInit): Promise<Response> {
    const token = await this.accessTokenFactory();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    if (init?.headers) {
      Object.assign(headers, init.headers);
    }
    const response = await this.fetchImpl(
      `https://sheets.googleapis.com/v4/spreadsheets${path}`,
      {
        ...init,
        headers,
      },
    );
    if (!response.ok) {
      throw new SheetsTransportError(
        `Google Sheets request failed: ${response.status}`,
        500,
      );
    }
    return response;
  }

  async getSpreadsheet(spreadsheetId: string): Promise<SpreadsheetMetadata> {
    const response = await this.request(
      `/${spreadsheetId}?fields=spreadsheetId,properties.title,sheets.properties`,
    );
    return (await response.json()) as SpreadsheetMetadata;
  }

  async batchGetValues(
    spreadsheetId: string,
    ranges: readonly string[],
  ): Promise<readonly SheetsTransportValueRange[]> {
    const params = new URLSearchParams({
      valueRenderOption: 'UNFORMATTED_VALUE',
    });
    for (const range of ranges) {
      params.append('ranges', range);
    }
    const response = await this.request(
      `/${spreadsheetId}/values:batchGet?${params.toString()}`,
    );
    const body = (await response.json()) as {
      valueRanges?: SheetsTransportValueRange[];
    };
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
