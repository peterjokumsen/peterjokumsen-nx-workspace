export type FamilyQuestRuntimeEnvironment = 'staging' | 'production';

export interface DriveFileMetadata {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly parents?: readonly string[];
  readonly trashed?: boolean;
}

export interface GoogleDriveTransport {
  listFiles(folderId: string): Promise<readonly DriveFileMetadata[]>;
  getFileMetadata(fileId: string): Promise<DriveFileMetadata>;
  getFileContent(fileId: string): Promise<string>;
  getFileBytes(fileId: string): Promise<Uint8Array>;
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
      fields: 'files(id,name,mimeType,parents,trashed)',
    });
    const response = await this.request(`/files?${params.toString()}`);
    const body = (await response.json()) as { files?: DriveFileMetadata[] };
    return body.files ?? [];
  }

  async getFileMetadata(fileId: string): Promise<DriveFileMetadata> {
    const response = await this.request(
      `/files/${fileId}?fields=id,name,mimeType,parents,trashed`,
    );
    return (await response.json()) as DriveFileMetadata;
  }

  async getFileContent(fileId: string): Promise<string> {
    const response = await this.request(`/files/${fileId}?alt=media`);
    return response.text();
  }

  async getFileBytes(fileId: string): Promise<Uint8Array> {
    const response = await this.request(`/files/${fileId}?alt=media`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

export function createGoogleDriveTransport(
  options: ConstructorParameters<typeof GoogleDriveHttpTransport>[0],
): GoogleDriveTransport {
  return new GoogleDriveHttpTransport(options);
}

interface FakeDriveFile {
  readonly metadata: DriveFileMetadata;
  readonly bytes: Uint8Array;
}

export class FakeGoogleDriveTransport implements GoogleDriveTransport {
  readonly environment: FamilyQuestRuntimeEnvironment;
  private readonly files = new Map<string, FakeDriveFile>();

  constructor(environment: FamilyQuestRuntimeEnvironment = 'staging') {
    this.environment = environment;
  }

  setFile(metadata: DriveFileMetadata, content: string | Uint8Array): void {
    const bytes =
      typeof content === 'string'
        ? new TextEncoder().encode(content)
        : new Uint8Array(content);
    this.files.set(metadata.id, { metadata, bytes });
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
    return new TextDecoder().decode(file.bytes);
  }

  async getFileBytes(fileId: string): Promise<Uint8Array> {
    const file = this.files.get(fileId);
    if (file === undefined) {
      throw new Error('Synthetic Drive file not found.');
    }
    return new Uint8Array(file.bytes);
  }
}
