export interface VaultFile {
  path: string;
  content: string;
  mtimeMs: number;
  contentHash: string;
}

export interface VaultFileMeta {
  path: string;
  mtimeMs: number;
}

export interface WriteVaultResult {
  path: string;
  contentHash: string;
  mtimeMs: number;
  snapshotPath?: string;
}

export interface VaultPort {
  read(relativePath: string): Promise<VaultFile | null>;
  write(
    relativePath: string,
    content: string,
    options?: { snapshot?: boolean },
  ): Promise<WriteVaultResult>;
  archive(relativePath: string): Promise<{ archivedPath: string }>;
  listFiles(): Promise<VaultFileMeta[]>;
}
