export type FamilyQuestRuntimeEnvironment = 'staging' | 'production';

export interface DriveFileMetadata {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly parents?: readonly string[];
}

export interface GoogleDriveTransport {
  listFiles(folderId: string): Promise<readonly DriveFileMetadata[]>;
  getFileMetadata(fileId: string): Promise<DriveFileMetadata>;
  getFileContent(fileId: string): Promise<string>;
}

export class GoogleDriveHttpTransport implements GoogleDriveTransport {
  readonly environment: FamilyQuestRuntimeEnvironment;
  private readonly fetchImpl: typeof fetch;
  private readonly accessTokenFactory: () => Promise<string>;

  constructor(options: {
    readonly environment: FamilyQuestRuntimeEnvironment;
    readonly fetchImpl?: typeof fetch;
    readonly accessTokenFactory?: () => Promise<string>;
  }) {
    this.environment = options.environment;
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (options.accessTokenFactory) {
      this.accessTokenFactory = options.accessTokenFactory;
    } else {
      this.accessTokenFactory = async () => {
        throw new Error('Google Drive access token factory not configured');
      };
    }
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
      fields: 'files(id,name,mimeType,parents)',
    });
    const response = await this.request(`/files?${params.toString()}`);
    const body = (await response.json()) as { files?: DriveFileMetadata[] };
    return body.files ?? [];
  }

  async getFileMetadata(fileId: string): Promise<DriveFileMetadata> {
    const response = await this.request(
      `/files/${fileId}?fields=id,name,mimeType,parents`,
    );
    return (await response.json()) as DriveFileMetadata;
  }

  async getFileContent(fileId: string): Promise<string> {
    const response = await this.request(`/files/${fileId}?alt=media`);
    return response.text();
  }
}

export function createGoogleDriveTransport(
  options: ConstructorParameters<typeof GoogleDriveHttpTransport>[0],
): GoogleDriveTransport {
  return new GoogleDriveHttpTransport(options);
}

interface FakeDriveFile {
  readonly metadata: DriveFileMetadata;
  readonly content: string;
}

export class FakeGoogleDriveTransport implements GoogleDriveTransport {
  readonly environment: FamilyQuestRuntimeEnvironment;
  private readonly files = new Map<string, FakeDriveFile>();

  constructor(environment: FamilyQuestRuntimeEnvironment = 'staging') {
    this.environment = environment;
  }

  setFile(metadata: DriveFileMetadata, content: string): void {
    this.files.set(metadata.id, { metadata, content });
  }

  deleteFile(fileId: string): void {
    this.files.delete(fileId);
  }

  async listFiles(folderId: string): Promise<readonly DriveFileMetadata[]> {
    return [...this.files.values()]
      .map((file) => file.metadata)
      .filter((metadata) => metadata.parents?.includes(folderId) ?? false);
  }

  async getFileMetadata(fileId: string): Promise<DriveFileMetadata> {
    const file = this.files.get(fileId);
    if (file === undefined) {
      throw new Error('Synthetic Drive file not found.');
    }
    return file.metadata;
  }

  async getFileContent(fileId: string): Promise<string> {
    const file = this.files.get(fileId);
    if (file === undefined) {
      throw new Error('Synthetic Drive file not found.');
    }
    return file.content;
  }
}
