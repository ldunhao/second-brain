import {
  chunkMarkdownNote,
  parseNoteMarkdown,
  type ChunkOptions,
} from "../domain/index.js";
import type {
  EmbeddingPort,
  IndexJobMessage,
  StoragePort,
  VaultPort,
  VectorSearchPort,
} from "../ports/index.js";

export interface IndexNoteResult {
  action: "indexed" | "skipped" | "deleted";
  path: string;
  chunkCount?: number;
}

export class IndexNoteUseCase {
  constructor(
    private readonly vault: VaultPort,
    private readonly storage: StoragePort,
    private readonly embedder: EmbeddingPort,
    private readonly search: VectorSearchPort,
    private readonly chunkOptions: ChunkOptions = {},
  ) {}

  async execute(
    job: IndexJobMessage,
    options: { force?: boolean } = {},
  ): Promise<IndexNoteResult> {
    if (job.type === "delete") {
      await this.search.deleteNote(job.namespace, job.path);
      return { action: "deleted", path: job.path };
    }

    const vaultFile = await this.vault.read(job.path);
    const storageKey = `${job.namespace}/${job.path}`;
    const rawContent = vaultFile?.content ?? (await this.storage.getObject(storageKey));

    if (rawContent === null) {
      await this.search.deleteNote(job.namespace, job.path);
      return { action: "deleted", path: job.path };
    }

    const mtimeMs = vaultFile?.mtimeMs ?? Date.now();
    const parsed = parseNoteMarkdown(job.path, rawContent, {
      fallbackUpdatedAt: new Date(mtimeMs).toISOString(),
    });

    if (!options.force) {
      const syncState = await this.search.getSyncState(job.namespace, job.path);
      if (syncState?.state === "indexed" && syncState.contentHash === parsed.contentHash) {
        return { action: "skipped", path: job.path };
      }
    }

    try {
      const chunkDrafts = chunkMarkdownNote(parsed, this.chunkOptions);
      const vectors = await this.embedder.embed(chunkDrafts.map((c) => c.contextualText));

      const dimensions = vectors[0]?.length ?? 0;
      if (dimensions > 0) {
        await this.search.ensureIndexMetadata(
          job.namespace,
          this.embedder.modelId,
          dimensions,
          `markdown-heading-${this.chunkOptions.maxChunkChars ?? 1500}-${this.chunkOptions.overlapChars ?? 200}`,
        );
      }

      await this.search.upsertNoteAndChunks({
        namespace: job.namespace,
        path: parsed.path,
        metadata: parsed.metadata,
        wikilinks: parsed.wikilinks,
        contentHash: parsed.contentHash,
        fileMtimeMs: mtimeMs,
        chunks: chunkDrafts.map((draft, idx) => ({
          ...draft,
          embedding: vectors[idx]!,
        })),
      });

      return {
        action: "indexed",
        path: parsed.path,
        chunkCount: chunkDrafts.length,
      };
    } catch (err) {
      await this.search.upsertSyncState({
        namespace: job.namespace,
        path: parsed.path,
        contentHash: parsed.contentHash,
        fileMtimeMs: mtimeMs,
        state: "failed",
        lastError: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }
}
