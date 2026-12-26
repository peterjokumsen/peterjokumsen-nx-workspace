export interface DriveFileMetadata {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
}

export interface GoogleDriveTransport {
  listFiles(folderId: string): Promise<readonly DriveFileMetadata[]>;
  getFileMetadata(fileId: string): Promise<DriveFileMetadata>;
}

export class GoogleDriveHttpTransport implements GoogleDriveTransport {
  private readonly fetchImpl: typeof fetch;
  private readonly accessTokenFactory: () => Promise<string>;

  constructor(options: {
    readonly environment: 'staging' | 'production';
    readonly fetchImpl?: typeof fetch;
    readonly accessTokenFactory?: () => Promise<string>;
  }) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (options.accessTokenFactory) {
      this.accessTokenFactory = options.accessTokenFactory;
    } else {
      this.accessTokenFactory = async () => {
        throw new Error('Google Drive access token factory not configured');
      };
    }
    // environment retained for future account resolution
  }

  private async request(path: string): Promise<Response> {
    const token = await this.accessTokenFactory();
    const response = await this.fetchImpl(
      `https://www.googleapis.com/drive/v3${path}`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (!response.ok)
      throw new Error(`Drive request failed: ${response.status}`);
    return response;
  }

  async listFiles(folderId: string): Promise<readonly DriveFileMetadata[]> {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and trashed=false`,
      fields: 'files(id,name,mimeType)',
    });
    const response = await this.request(`/files?${params.toString()}`);
    const body = (await response.json()) as { files?: DriveFileMetadata[] };
    return body.files ?? [];
  }

  async getFileMetadata(fileId: string): Promise<DriveFileMetadata> {
    const response = await this.request(
      `/files/${fileId}?fields=id,name,mimeType`,
    );
    return (await response.json()) as DriveFileMetadata;
  }
}

export function createGoogleDriveTransport(
  options: ConstructorParameters<typeof GoogleDriveHttpTransport>[0],
): GoogleDriveTransport {
  return new GoogleDriveHttpTransport(options);
}
