import type {
  FtsSearchCandidate,
  NoteChunkDraft,
  NoteMetadata,
  NoteStatus,
  VectorSearchCandidate,
} from "../domain/index.js";

export interface IndexMetadata {
  namespace: string;
  embeddingModel: string;
  dimensions: number;
  chunkStrategy: string;
  updatedAt: string;
}

export type SyncStatus = "pending" | "indexed" | "failed";

export interface SyncState {
  namespace: string;
  path: string;
  contentHash: string;
  fileMtimeMs: number;
  state: SyncStatus;
  lastError: string | null;
  updatedAt: string;
}

export interface IndexedChunkInput extends NoteChunkDraft {
  embedding: number[];
}

export interface UpsertIndexedNoteInput {
  namespace: string;
  path: string;
  metadata: NoteMetadata;
  wikilinks: string[];
  contentHash: string;
  fileMtimeMs: number;
  chunks: IndexedChunkInput[];
}

export interface SearchFilter {
  namespace: string;
  domain?: string;
  tags?: string[];
  status?: NoteStatus;
  limit: number;
}

export interface ListNotesFilter {
  namespace: string;
  domain?: string;
  tags?: string[];
  status?: NoteStatus;
  limit?: number;
}

export interface NoteSummary {
  path: string;
  title: string;
  domain: string;
  tags: string[];
  status: NoteStatus;
  wikilinks: string[];
  updatedAt: string;
}

export interface VectorSearchPort {
  getIndexMetadata(namespace: string): Promise<IndexMetadata | null>;
  ensureIndexMetadata(
    namespace: string,
    embeddingModel: string,
    dimensions: number,
    chunkStrategy: string,
  ): Promise<void>;
  getSyncState(namespace: string, path: string): Promise<SyncState | null>;
  listSyncStates(namespace: string): Promise<SyncState[]>;
  upsertSyncState(input: {
    namespace: string;
    path: string;
    contentHash: string;
    fileMtimeMs: number;
    state: SyncStatus;
    lastError?: string | null;
  }): Promise<void>;
  deleteSyncState(namespace: string, path: string): Promise<void>;
  upsertNoteAndChunks(input: UpsertIndexedNoteInput): Promise<void>;
  deleteNote(namespace: string, path: string): Promise<void>;
  vectorSearch(
    embedding: number[],
    filter: SearchFilter,
  ): Promise<VectorSearchCandidate[]>;
  ftsSearch(query: string, filter: SearchFilter): Promise<FtsSearchCandidate[]>;
  listNotes(filter: ListNotesFilter): Promise<NoteSummary[]>;
}
