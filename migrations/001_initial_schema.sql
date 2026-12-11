CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS index_metadata (
  namespace        TEXT PRIMARY KEY,
  embedding_model  TEXT NOT NULL,
  dimensions       INTEGER NOT NULL,
  chunk_strategy   TEXT NOT NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notes (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  namespace        TEXT NOT NULL DEFAULT 'default',
  path             TEXT NOT NULL,
  title            TEXT NOT NULL,
  domain           TEXT NOT NULL,
  tags             TEXT[] NOT NULL DEFAULT '{}',
  status           TEXT NOT NULL DEFAULT 'active',
  wikilinks        TEXT[] NOT NULL DEFAULT '{}',
  frontmatter      JSONB NOT NULL DEFAULT '{}',
  content_hash     TEXT NOT NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (namespace, path)
);

CREATE TABLE IF NOT EXISTS note_chunks (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id          UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  namespace        TEXT NOT NULL DEFAULT 'default',
  chunk_index      INTEGER NOT NULL,
  heading_path     TEXT NOT NULL,
  content          TEXT NOT NULL,
  contextual_text  TEXT NOT NULL,
  token_estimate   INTEGER NOT NULL,
  fts              TSVECTOR GENERATED ALWAYS AS (
                     to_tsvector('simple', coalesce(heading_path, '') || ' ' || content)
                   ) STORED,
  embedding        halfvec(__EMBEDDING_DIMENSIONS__),
  UNIQUE (note_id, chunk_index)
);

CREATE TABLE IF NOT EXISTS sync_state (
  namespace        TEXT NOT NULL DEFAULT 'default',
  path             TEXT NOT NULL,
  content_hash     TEXT NOT NULL,
  file_mtime_ms    BIGINT NOT NULL,
  state            TEXT NOT NULL,
  last_error       TEXT,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (namespace, path)
);

CREATE INDEX IF NOT EXISTS idx_notes_namespace_domain ON notes (namespace, domain);
CREATE INDEX IF NOT EXISTS idx_notes_namespace_status ON notes (namespace, status);
CREATE INDEX IF NOT EXISTS idx_notes_tags_gin ON notes USING GIN (tags);
CREATE INDEX IF NOT EXISTS idx_chunks_namespace ON note_chunks (namespace);
CREATE INDEX IF NOT EXISTS idx_chunks_fts_gin ON note_chunks USING GIN (fts);
CREATE INDEX IF NOT EXISTS idx_chunks_embedding_hnsw
  ON note_chunks USING hnsw (embedding halfvec_cosine_ops);
