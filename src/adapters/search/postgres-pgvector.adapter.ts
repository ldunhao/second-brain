import pg from "pg";
import pgvector from "pgvector/pg";
import type {
  FtsSearchCandidate,
  NoteStatus,
  VectorSearchCandidate,
} from "../../domain/index.js";
import type {
  IndexMetadata,
  ListNotesFilter,
  NoteSummary,
  SearchFilter,
  SyncState,
  SyncStatus,
  UpsertIndexedNoteInput,
  VectorSearchPort,
} from "../../ports/index.js";

const { Pool } = pg;

export class PostgresPgvectorAdapter implements VectorSearchPort {
  private readonly pool: pg.Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async getIndexMetadata(namespace: string): Promise<IndexMetadata | null> {
    const res = await this.pool.query(
      `SELECT namespace, embedding_model, dimensions, chunk_strategy, updated_at
       FROM index_metadata
       WHERE namespace = $1`,
      [namespace],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      namespace: row.namespace as string,
      embeddingModel: row.embedding_model as string,
      dimensions: Number(row.dimensions),
      chunkStrategy: row.chunk_strategy as string,
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }

  async ensureIndexMetadata(
    namespace: string,
    embeddingModel: string,
    dimensions: number,
    chunkStrategy: string,
  ): Promise<void> {
    const existing = await this.getIndexMetadata(namespace);
    if (existing && existing.dimensions !== dimensions) {
      throw new Error(
        `Embedding dimension mismatch for namespace "${namespace}": DB index expects ${existing.dimensions} (${existing.embeddingModel}), got ${dimensions} (${embeddingModel}). Run a clean reindex after updating schema.`,
      );
    }

    await this.pool.query(
      `INSERT INTO index_metadata (namespace, embedding_model, dimensions, chunk_strategy, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (namespace) DO UPDATE
         SET embedding_model = EXCLUDED.embedding_model,
             dimensions = EXCLUDED.dimensions,
             chunk_strategy = EXCLUDED.chunk_strategy,
             updated_at = now()`,
      [namespace, embeddingModel, dimensions, chunkStrategy],
    );
  }

  async getSyncState(namespace: string, notePath: string): Promise<SyncState | null> {
    const res = await this.pool.query(
      `SELECT namespace, path, content_hash, file_mtime_ms, state, last_error, updated_at
       FROM sync_state
       WHERE namespace = $1 AND path = $2`,
      [namespace, notePath],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      namespace: row.namespace as string,
      path: row.path as string,
      contentHash: row.content_hash as string,
      fileMtimeMs: Number(row.file_mtime_ms),
      state: row.state as SyncStatus,
      lastError: (row.last_error as string | null) ?? null,
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }

  async listSyncStates(namespace: string): Promise<SyncState[]> {
    const res = await this.pool.query(
      `SELECT namespace, path, content_hash, file_mtime_ms, state, last_error, updated_at
       FROM sync_state
       WHERE namespace = $1
       ORDER BY path ASC`,
      [namespace],
    );
    return res.rows.map((row) => ({
      namespace: row.namespace as string,
      path: row.path as string,
      contentHash: row.content_hash as string,
      fileMtimeMs: Number(row.file_mtime_ms),
      state: row.state as SyncStatus,
      lastError: (row.last_error as string | null) ?? null,
      updatedAt: new Date(row.updated_at as string).toISOString(),
    }));
  }

  async upsertSyncState(input: {
    namespace: string;
    path: string;
    contentHash: string;
    fileMtimeMs: number;
    state: SyncStatus;
    lastError?: string | null;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO sync_state (namespace, path, content_hash, file_mtime_ms, state, last_error, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (namespace, path) DO UPDATE
         SET content_hash = EXCLUDED.content_hash,
             file_mtime_ms = EXCLUDED.file_mtime_ms,
             state = EXCLUDED.state,
             last_error = EXCLUDED.last_error,
             updated_at = now()`,
      [
        input.namespace,
        input.path,
        input.contentHash,
        Math.trunc(input.fileMtimeMs),
        input.state,
        input.lastError ?? null,
      ],
    );
  }

  async deleteSyncState(namespace: string, notePath: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM sync_state WHERE namespace = $1 AND path = $2`,
      [namespace, notePath],
    );
  }

  async upsertNoteAndChunks(input: UpsertIndexedNoteInput): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const noteRes = await client.query<{ id: string }>(
        `INSERT INTO notes (
           namespace, path, title, domain, tags, status, wikilinks, frontmatter, content_hash, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::timestamptz)
         ON CONFLICT (namespace, path) DO UPDATE
           SET title = EXCLUDED.title,
               domain = EXCLUDED.domain,
               tags = EXCLUDED.tags,
               status = EXCLUDED.status,
               wikilinks = EXCLUDED.wikilinks,
               frontmatter = EXCLUDED.frontmatter,
               content_hash = EXCLUDED.content_hash,
               updated_at = EXCLUDED.updated_at
         RETURNING id`,
        [
          input.namespace,
          input.path,
          input.metadata.title,
          input.metadata.domain,
          input.metadata.tags,
          input.metadata.status,
          input.wikilinks,
          JSON.stringify(input.metadata),
          input.contentHash,
          input.metadata.updated_at,
        ],
      );

      const noteId = noteRes.rows[0]?.id;
      if (!noteId) {
        throw new Error(`Failed to upsert note "${input.path}".`);
      }

      await client.query("DELETE FROM note_chunks WHERE note_id = $1", [noteId]);

      for (const chunk of input.chunks) {
        await client.query(
          `INSERT INTO note_chunks (
             note_id, namespace, chunk_index, heading_path, content, contextual_text, token_estimate, embedding
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            noteId,
            input.namespace,
            chunk.chunkIndex,
            chunk.headingPath,
            chunk.content,
            chunk.contextualText,
            chunk.tokenEstimate,
            pgvector.toSql(chunk.embedding),
          ],
        );
      }

      await client.query(
        `INSERT INTO sync_state (namespace, path, content_hash, file_mtime_ms, state, last_error, updated_at)
         VALUES ($1, $2, $3, $4, 'indexed', NULL, now())
         ON CONFLICT (namespace, path) DO UPDATE
           SET content_hash = EXCLUDED.content_hash,
               file_mtime_ms = EXCLUDED.file_mtime_ms,
               state = 'indexed',
               last_error = NULL,
               updated_at = now()`,
        [input.namespace, input.path, input.contentHash, Math.trunc(input.fileMtimeMs)],
      );

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteNote(namespace: string, notePath: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM notes WHERE namespace = $1 AND path = $2", [
        namespace,
        notePath,
      ]);
      await client.query("DELETE FROM sync_state WHERE namespace = $1 AND path = $2", [
        namespace,
        notePath,
      ]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  private buildFilterClauses(
    filter: { namespace: string; domain?: string; tags?: string[]; status?: NoteStatus },
    startParamIndex: number,
  ): { whereSql: string; params: unknown[] } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    let idx = startParamIndex;

    clauses.push(`n.namespace = $${idx++}`);
    params.push(filter.namespace);

    if (filter.status) {
      clauses.push(`n.status = $${idx++}`);
      params.push(filter.status);
    }

    if (filter.domain) {
      clauses.push(`(n.domain = $${idx} OR n.domain LIKE $${idx + 1})`);
      params.push(filter.domain, `${filter.domain}/%`);
      idx += 2;
    }

    if (filter.tags && filter.tags.length > 0) {
      clauses.push(`n.tags @> $${idx++}::text[]`);
      params.push(filter.tags.map((t) => t.toLowerCase()));
    }

    return {
      whereSql: clauses.join(" AND "),
      params,
    };
  }

  async vectorSearch(
    embedding: number[],
    filter: SearchFilter,
  ): Promise<VectorSearchCandidate[]> {
    const { whereSql, params } = this.buildFilterClauses(filter, 2);
    const limitParamIdx = params.length + 2;

    const sql = `
      SELECT
        c.id AS chunk_id,
        n.path AS note_path,
        n.title AS note_title,
        n.domain,
        n.tags,
        n.status,
        c.heading_path,
        c.chunk_index,
        c.content,
        (1 - (c.embedding <=> $1::halfvec)) AS cosine_similarity
      FROM note_chunks c
      INNER JOIN notes n ON n.id = c.note_id
      WHERE ${whereSql}
        AND c.embedding IS NOT NULL
      ORDER BY c.embedding <=> $1::halfvec ASC
      LIMIT $${limitParamIdx}
    `;

    const res = await this.pool.query(sql, [
      pgvector.toSql(embedding),
      ...params,
      filter.limit,
    ]);

    return res.rows.map((row) => ({
      chunkId: row.chunk_id as string,
      notePath: row.note_path as string,
      noteTitle: row.note_title as string,
      domain: row.domain as string,
      tags: (row.tags as string[]) ?? [],
      status: row.status as string,
      headingPath: row.heading_path as string,
      chunkIndex: Number(row.chunk_index),
      content: row.content as string,
      cosineSimilarity: Number(row.cosine_similarity),
    }));
  }

  async ftsSearch(query: string, filter: SearchFilter): Promise<FtsSearchCandidate[]> {
    const terms = Array.from(
      new Set(
        query
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, " ")
          .trim()
          .split(/\s+/)
          .filter((t) => t.length >= 2),
      ),
    );
    if (terms.length === 0) return [];

    // OR-joined lexemes behave like BM25 lexical matching: chunks matching more
    // query terms score highest via ts_rank_cd without dropping to 0 hits when
    // a single conversational word is absent from a chunk.
    const orTsQuery = terms.join(" | ");

    const { whereSql, params } = this.buildFilterClauses(filter, 2);
    const limitParamIdx = params.length + 2;

    const sql = `
      SELECT
        c.id AS chunk_id,
        n.path AS note_path,
        n.title AS note_title,
        n.domain,
        n.tags,
        n.status,
        c.heading_path,
        c.chunk_index,
        c.content,
        ts_rank_cd(c.fts, to_tsquery('simple', $1)) AS fts_score
      FROM note_chunks c
      INNER JOIN notes n ON n.id = c.note_id
      WHERE ${whereSql}
        AND c.fts @@ to_tsquery('simple', $1)
      ORDER BY fts_score DESC, c.chunk_index ASC
      LIMIT $${limitParamIdx}
    `;

    const res = await this.pool.query(sql, [orTsQuery, ...params, filter.limit]);

    return res.rows.map((row) => ({
      chunkId: row.chunk_id as string,
      notePath: row.note_path as string,
      noteTitle: row.note_title as string,
      domain: row.domain as string,
      tags: (row.tags as string[]) ?? [],
      status: row.status as string,
      headingPath: row.heading_path as string,
      chunkIndex: Number(row.chunk_index),
      content: row.content as string,
      ftsScore: Number(row.fts_score),
    }));
  }

  async listNotes(filter: ListNotesFilter): Promise<NoteSummary[]> {
    const { whereSql, params } = this.buildFilterClauses(filter, 1);
    const limitParamIdx = params.length + 1;

    const sql = `
      SELECT path, title, domain, tags, status, wikilinks, updated_at
      FROM notes n
      WHERE ${whereSql}
      ORDER BY updated_at DESC, path ASC
      LIMIT $${limitParamIdx}
    `;

    const res = await this.pool.query(sql, [...params, filter.limit ?? 50]);
    return res.rows.map((row) => ({
      path: row.path as string,
      title: row.title as string,
      domain: row.domain as string,
      tags: (row.tags as string[]) ?? [],
      status: row.status as NoteStatus,
      wikilinks: (row.wikilinks as string[]) ?? [],
      updatedAt: new Date(row.updated_at as string).toISOString(),
    }));
  }
}
