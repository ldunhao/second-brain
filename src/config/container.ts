import { FakeEmbeddingAdapter } from "../adapters/embedding/fake.adapter.js";
import { OpenRouterEmbeddingAdapter } from "../adapters/embedding/openrouter.adapter.js";
import { AwsSqsQueueAdapter } from "../adapters/queue/aws-sqs.adapter.js";
import { PostgresPgvectorAdapter } from "../adapters/search/postgres-pgvector.adapter.js";
import { AwsS3StorageAdapter } from "../adapters/storage/aws-s3.adapter.js";
import { LocalFilesystemVaultAdapter } from "../adapters/vault/local-fs.adapter.js";
import {
  ArchiveNoteUseCase,
  IndexNoteUseCase,
  ListNotesUseCase,
  PatchNoteUseCase,
  ReadNoteUseCase,
  ReconcileVaultUseCase,
  SearchNotesUseCase,
  WriteNoteUseCase,
} from "../application/index.js";
import type {
  EmbeddingPort,
  QueuePort,
  StoragePort,
  VaultPort,
  VectorSearchPort,
} from "../ports/index.js";
import { loadConfig, type AppConfig } from "./env.js";

export interface AppContainer {
  config: AppConfig;
  ports: {
    vault: VaultPort;
    storage: StoragePort;
    queue: QueuePort;
    embedder: EmbeddingPort;
    search: VectorSearchPort;
  };
  useCases: {
    writeNote: WriteNoteUseCase;
    patchNote: PatchNoteUseCase;
    readNote: ReadNoteUseCase;
    listNotes: ListNotesUseCase;
    archiveNote: ArchiveNoteUseCase;
    searchNotes: SearchNotesUseCase;
    indexNote: IndexNoteUseCase;
    reconcileVault: ReconcileVaultUseCase;
  };
  close(): Promise<void>;
}

export function createContainer(
  configOverrides: Partial<Record<string, string | undefined>> = {},
): AppContainer {
  const config = loadConfig(configOverrides);

  const vault = new LocalFilesystemVaultAdapter(config.VAULT_PATH);
  const storage = new AwsS3StorageAdapter(config);
  const queue = new AwsSqsQueueAdapter(config);
  const pgSearch = new PostgresPgvectorAdapter(config.DATABASE_URL);

  const embedder: EmbeddingPort =
    config.EMBEDDING_ADAPTER === "fake"
      ? new FakeEmbeddingAdapter(config.EMBEDDING_DIMENSIONS)
      : new OpenRouterEmbeddingAdapter({
          apiKey: config.OPENROUTER_API_KEY ?? "",
          modelId: config.EMBEDDING_MODEL,
          baseUrl: config.OPENROUTER_BASE_URL,
          batchSize: config.EMBEDDING_BATCH_SIZE,
        });

  const writeNote = new WriteNoteUseCase(vault, storage, queue, pgSearch);
  const patchNote = new PatchNoteUseCase(vault, writeNote);
  const readNote = new ReadNoteUseCase(vault);
  const listNotes = new ListNotesUseCase(pgSearch);
  const archiveNote = new ArchiveNoteUseCase(vault, storage, pgSearch);
  const searchNotes = new SearchNotesUseCase(embedder, pgSearch, config.RRF_K);
  const indexNote = new IndexNoteUseCase(vault, storage, embedder, pgSearch, {
    maxChunkChars: config.CHUNK_MAX_CHARS,
    overlapChars: config.CHUNK_OVERLAP_CHARS,
  });
  const reconcileVault = new ReconcileVaultUseCase(vault, storage, queue, pgSearch);

  return {
    config,
    ports: {
      vault,
      storage,
      queue,
      embedder,
      search: pgSearch,
    },
    useCases: {
      writeNote,
      patchNote,
      readNote,
      listNotes,
      archiveNote,
      searchNotes,
      indexNote,
      reconcileVault,
    },
    async close() {
      await pgSearch.close();
    },
  };
}
