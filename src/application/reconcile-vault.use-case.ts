import type { QueuePort, StoragePort, VaultPort, VectorSearchPort } from "../ports/index.js";

export interface ReconcileSummary {
  scanned: number;
  enqueuedUpserts: number;
  enqueuedDeletes: number;
  syncedToStorageOnly: number;
  unchanged: number;
}

export class ReconcileVaultUseCase {
  constructor(
    private readonly vault: VaultPort,
    private readonly storage: StoragePort,
    private readonly queue: QueuePort,
    private readonly search: VectorSearchPort,
  ) {}

  async execute(
    namespace: string,
    options: { forceReindex?: boolean; ensureStorageMirrored?: boolean } = {},
  ): Promise<ReconcileSummary> {
    const [diskFiles, existingStates] = await Promise.all([
      this.vault.listFiles(),
      this.search.listSyncStates(namespace),
    ]);

    const stateByPath = new Map(existingStates.map((s) => [s.path, s]));
    const diskPathSet = new Set(diskFiles.map((f) => f.path));

    let enqueuedUpserts = 0;
    let enqueuedDeletes = 0;
    let syncedToStorageOnly = 0;
    let unchanged = 0;

    for (const fileMeta of diskFiles) {
      const existing = stateByPath.get(fileMeta.path);
      const storageKey = `${namespace}/${fileMeta.path}`;

      // Fast path when mtime matches and already indexed (unless forceReindex)
      if (
        !options.forceReindex &&
        existing &&
        existing.state === "indexed" &&
        existing.fileMtimeMs === fileMeta.mtimeMs
      ) {
        if (options.ensureStorageMirrored) {
          const remote = await this.storage.getObject(storageKey);
          if (remote === null) {
            const disk = await this.vault.read(fileMeta.path);
            if (disk) {
              await this.storage.putObject(storageKey, disk.content, disk.contentHash);
              syncedToStorageOnly += 1;
              continue;
            }
          }
        }
        unchanged += 1;
        continue;
      }

      const disk = await this.vault.read(fileMeta.path);
      if (!disk) continue;

      if (
        !options.forceReindex &&
        existing &&
        existing.state === "indexed" &&
        existing.contentHash === disk.contentHash
      ) {
        // Content identical, just update mtime and ensure storage mirror
        await this.search.upsertSyncState({
          namespace,
          path: disk.path,
          contentHash: disk.contentHash,
          fileMtimeMs: disk.mtimeMs,
          state: "indexed",
        });
        if (options.ensureStorageMirrored) {
          const remote = await this.storage.getObject(storageKey);
          if (remote === null) {
            await this.storage.putObject(storageKey, disk.content, disk.contentHash);
            syncedToStorageOnly += 1;
            continue;
          }
        }
        unchanged += 1;
        continue;
      }

      await this.storage.putObject(storageKey, disk.content, disk.contentHash);
      await this.search.upsertSyncState({
        namespace,
        path: disk.path,
        contentHash: disk.contentHash,
        fileMtimeMs: disk.mtimeMs,
        state: "pending",
      });
      await this.queue.enqueue({
        type: "upsert",
        namespace,
        path: disk.path,
        contentHash: disk.contentHash,
        enqueuedAt: new Date().toISOString(),
      });
      enqueuedUpserts += 1;
    }

    // Handle notes deleted from disk while worker was stopped
    for (const prevState of existingStates) {
      if (!diskPathSet.has(prevState.path)) {
        await this.storage.deleteObject(`${namespace}/${prevState.path}`);
        await this.queue.enqueue({
          type: "delete",
          namespace,
          path: prevState.path,
          enqueuedAt: new Date().toISOString(),
        });
        enqueuedDeletes += 1;
      }
    }

    return {
      scanned: diskFiles.length,
      enqueuedUpserts,
      enqueuedDeletes,
      syncedToStorageOnly,
      unchanged,
    };
  }
}
