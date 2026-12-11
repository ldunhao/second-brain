export interface StoragePort {
  ensureReady(): Promise<void>;
  putObject(key: string, body: string, contentHash: string): Promise<void>;
  getObject(key: string): Promise<string | null>;
  deleteObject(key: string): Promise<void>;
}
