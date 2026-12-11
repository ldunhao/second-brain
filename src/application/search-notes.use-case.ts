import {
  fuseReciprocalRank,
  type FusedSearchHit,
  type NoteStatus,
} from "../domain/index.js";
import type { EmbeddingPort, VectorSearchPort } from "../ports/index.js";

export type RetrievalMode = "hybrid" | "vector" | "fts";

export interface SearchNotesInput {
  namespace: string;
  query: string;
  domain?: string;
  tags?: string[];
  status?: NoteStatus;
  limit?: number;
  mode?: RetrievalMode;
  rrfK?: number;
}

export interface SearchTimings {
  embedMs: number;
  dbMs: number;
  totalMs: number;
}

export interface SearchNotesOutput {
  query: string;
  mode: RetrievalMode;
  results: FusedSearchHit[];
  timings: SearchTimings;
}

export class SearchNotesUseCase {
  constructor(
    private readonly embedder: EmbeddingPort,
    private readonly search: VectorSearchPort,
    private readonly defaultRrfK = 60,
  ) {}

  async execute(input: SearchNotesInput): Promise<SearchNotesOutput> {
    const totalStart = performance.now();
    const limit = Math.min(50, Math.max(1, input.limit ?? 5));
    const candidateLimit = Math.max(20, limit * 4);
    const mode = input.mode ?? "hybrid";
    const rrfK = input.rrfK ?? this.defaultRrfK;

    const filter = {
      namespace: input.namespace,
      status: input.status ?? ("active" as NoteStatus),
      limit: candidateLimit,
      ...(input.domain ? { domain: input.domain } : {}),
      ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
    };

    let embedMs = 0;
    let queryVector: number[] | null = null;
    if (mode === "hybrid" || mode === "vector") {
      const embedStart = performance.now();
      const [vec] = await this.embedder.embed([input.query]);
      embedMs = Number((performance.now() - embedStart).toFixed(2));
      queryVector = vec ?? null;
    }

    const dbStart = performance.now();
    const [vectorCandidates, ftsCandidates] = await Promise.all([
      queryVector ? this.search.vectorSearch(queryVector, filter) : Promise.resolve([]),
      mode === "hybrid" || mode === "fts"
        ? this.search.ftsSearch(input.query, filter)
        : Promise.resolve([]),
    ]);
    const dbMs = Number((performance.now() - dbStart).toFixed(2));

    const results = fuseReciprocalRank(vectorCandidates, ftsCandidates, {
      k: rrfK,
      limit,
    });

    const totalMs = Number((performance.now() - totalStart).toFixed(2));
    return {
      query: input.query,
      mode,
      results,
      timings: { embedMs, dbMs, totalMs },
    };
  }
}
