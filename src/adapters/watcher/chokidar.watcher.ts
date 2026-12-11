import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import { normalizeNotePath } from "../../domain/index.js";
import type { QueuePort, StoragePort, VaultPort, VectorSearchPort } from "../../ports/index.js";

export interface WatcherOptions {
  vaultRoot: string;
  namespace: string;
  debounceMs?: number;
  onEventProcessed?: (event: {
    kind: "upsert" | "delete" | "echo-ignored";
    path: string;
  }) => void;
  logger?: (message: string) => void;
}

export class ChokidarVaultWatcher {
  private watcher: FSWatcher | null = null;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly debounceMs: number;
  private readonly log: (message: string) => void;

  constructor(
    private readonly vault: VaultPort,
    private readonly storage: StoragePort,
    private readonly queue: QueuePort,
    private readonly search: VectorSearchPort,
    private readonly options: WatcherOptions,
  ) {
    this.debounceMs = options.debounceMs ?? 500;
    this.log = options.logger ?? ((msg) => console.error(`[watcher] ${msg}`));
  }

  async start(): Promise<void> {
    if (this.watcher) return;
    const rootAbs = path.resolve(this.options.vaultRoot);

    this.watcher = chokidar.watch(rootAbs, {
      ignoreInitial: true,
      persistent: true,
      ignored: (targetPath: string) => {
        const rel = path.relative(rootAbs, targetPath).replaceAll("\\", "/");
        if (!rel || rel === ".") return false;
        const segments = rel.split("/");
        if (segments.some((s) => s.startsWith("."))) return true;
        if (segments[0] === "archive") return true;
        return false;
      },
      awaitWriteFinish: {
        stabilityThreshold: 150,
        pollInterval: 50,
      },
    });

    const schedule = (absPath: string, kind: "upsert" | "delete") => {
      if (!absPath.endsWith(".md")) return;
      const rawRel = path.relative(rootAbs, absPath).replaceAll("\\", "/");
      let relPath: string;
      try {
        relPath = normalizeNotePath(rawRel, { allowArchive: false });
      } catch {
        return;
      }

      const prev = this.timers.get(relPath);
      if (prev) clearTimeout(prev);

      const timer = setTimeout(() => {
        this.timers.delete(relPath);
        void this.handleEvent(relPath, kind).catch((err) => {
          this.log(`Error handling ${kind} for ${relPath}: ${String(err)}`);
        });
      }, this.debounceMs);

      this.timers.set(relPath, timer);
    };

    this.watcher.on("add", (p) => schedule(p, "upsert"));
    this.watcher.on("change", (p) => schedule(p, "upsert"));
    this.watcher.on("unlink", (p) => schedule(p, "delete"));

    await new Promise<void>((resolve, reject) => {
      this.watcher!.once("ready", () => resolve());
      this.watcher!.once("error", (err) => reject(err));
    });

    this.log(`Watching ${rootAbs} (debounce=${this.debounceMs}ms)`);
  }

  async stop(): Promise<void> {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
  }

  private async handleEvent(relativePath: string, kind: "upsert" | "delete"): Promise<void> {
    const { namespace } = this.options;
    const storageKey = `${namespace}/${relativePath}`;

    if (kind === "delete") {
      const existingState = await this.search.getSyncState(namespace, relativePath);
      if (!existingState) {
        this.options.onEventProcessed?.({ kind: "echo-ignored", path: relativePath });
        return;
      }
      await this.storage.deleteObject(storageKey);
      await this.queue.enqueue({
        type: "delete",
        namespace,
        path: relativePath,
        enqueuedAt: new Date().toISOString(),
      });
      this.log(`Enqueued delete: ${relativePath}`);
      this.options.onEventProcessed?.({ kind: "delete", path: relativePath });
      return;
    }

    const file = await this.vault.read(relativePath);
    if (!file) return;

    // Echo-loop suppression: if MCP write already recorded this exact SHA-256 hash
    // (as pending or indexed), skip re-uploading and re-enqueueing.
    const existingState = await this.search.getSyncState(namespace, relativePath);
    if (
      existingState &&
      existingState.contentHash === file.contentHash &&
      (existingState.state === "pending" || existingState.state === "indexed")
    ) {
      this.options.onEventProcessed?.({ kind: "echo-ignored", path: relativePath });
      return;
    }

    await this.storage.putObject(storageKey, file.content, file.contentHash);
    await this.search.upsertSyncState({
      namespace,
      path: relativePath,
      contentHash: file.contentHash,
      fileMtimeMs: file.mtimeMs,
      state: "pending",
    });
    await this.queue.enqueue({
      type: "upsert",
      namespace,
      path: relativePath,
      contentHash: file.contentHash,
      enqueuedAt: new Date().toISOString(),
    });
    this.log(`Enqueued upsert: ${relativePath}`);
    this.options.onEventProcessed?.({ kind: "upsert", path: relativePath });
  }
}
