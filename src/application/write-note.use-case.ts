import {
  inferDomainFromPath,
  inferTitleFromPath,
  normalizeNotePath,
  parseNoteMarkdown,
  serializeNoteMarkdown,
  type NoteMetadata,
  type NoteStatus,
} from "../domain/index.js";
import type { QueuePort, StoragePort, VaultPort, VectorSearchPort } from "../ports/index.js";

export interface WriteNoteInput {
  namespace: string;
  path: string;
  content: string;
  frontmatter?: Partial<NoteMetadata>;
  overwrite?: boolean;
}

export interface WriteNoteOutput {
  path: string;
  contentHash: string;
  snapshotPath?: string;
  metadata: NoteMetadata;
}

export class WriteNoteUseCase {
  constructor(
    private readonly vault: VaultPort,
    private readonly storage: StoragePort,
    private readonly queue: QueuePort,
    private readonly search: VectorSearchPort,
  ) {}

  async execute(input: WriteNoteInput): Promise<WriteNoteOutput> {
    const normalizedPath = normalizeNotePath(input.path, { allowArchive: false });

    const existing = await this.vault.read(normalizedPath);
    if (existing && input.overwrite === false) {
      throw new Error(`Note already exists and overwrite=false: "${normalizedPath}".`);
    }

    const nowIso = new Date().toISOString();
    const parsedIncoming = parseNoteMarkdown(normalizedPath, input.content, {
      fallbackUpdatedAt: nowIso,
    });

    const mergedMetadata: NoteMetadata = {
      ...parsedIncoming.metadata,
      ...(input.frontmatter ?? {}),
      title:
        (typeof input.frontmatter?.title === "string" && input.frontmatter.title.trim()) ||
        parsedIncoming.metadata.title ||
        inferTitleFromPath(normalizedPath),
      domain:
        (typeof input.frontmatter?.domain === "string" && input.frontmatter.domain.trim()) ||
        parsedIncoming.metadata.domain ||
        inferDomainFromPath(normalizedPath),
      tags: Array.isArray(input.frontmatter?.tags)
        ? Array.from(
            new Set(
              input.frontmatter.tags
                .map((t) => String(t).trim().toLowerCase())
                .filter(Boolean),
            ),
          )
        : parsedIncoming.metadata.tags,
      status: (input.frontmatter?.status as NoteStatus | undefined) ?? parsedIncoming.metadata.status,
      updated_at: nowIso,
    };

    const serialized = serializeNoteMarkdown(mergedMetadata, parsedIncoming.body);
    const written = await this.vault.write(normalizedPath, serialized, { snapshot: true });

    // Record pending hash BEFORE / alongside write so OS filesystem watcher ignores our own echo
    await this.search.upsertSyncState({
      namespace: input.namespace,
      path: normalizedPath,
      contentHash: written.contentHash,
      fileMtimeMs: written.mtimeMs,
      state: "pending",
    });

    const storageKey = `${input.namespace}/${normalizedPath}`;
    await this.storage.putObject(storageKey, serialized, written.contentHash);

    await this.queue.enqueue({
      type: "upsert",
      namespace: input.namespace,
      path: normalizedPath,
      contentHash: written.contentHash,
      enqueuedAt: nowIso,
    });

    return {
      path: normalizedPath,
      contentHash: written.contentHash,
      ...(written.snapshotPath ? { snapshotPath: written.snapshotPath } : {}),
      metadata: mergedMetadata,
    };
  }
}
