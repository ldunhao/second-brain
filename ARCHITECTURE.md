# SecondBrain — Architecture Specification

A local-first, cloud-ready **Second Brain** powered by **Model Context Protocol (MCP)** and an explicit, observable **Retrieval-Augmented Generation (RAG)** pipeline built with **Hexagonal Architecture (Ports & Adapters)**.

It gives every AI client (Claude Code, Antigravity, Orca, and later remote web/mobile clients) persistent, searchable memory over plain Markdown notes across both technical and personal domains (projects, travel research, wishlists, architecture decisions, references) — while keeping personal notes outside the code repository so the codebase remains cleanly shareable and self-hostable.

---

## 1. Design Goals & Boundaries

### In Scope (v1)
- **Unified personal & technical knowledge base**: plain Markdown files with standardized YAML frontmatter, `[[wikilinks]]`, domain folders, and optional domain templates.
- **Human + AI editable source of truth**: edit notes directly in any editor (VS Code, Obsidian, Orca) or through MCP tools.
- **Explicit, observable RAG pipeline**: Markdown-aware heading chunking with contextual prefixes, hybrid search (`pgvector` cosine + PostgreSQL FTS) fused with **Reciprocal Rank Fusion (RRF)**, score inspection (`explain_search`), and an automated retrieval evaluation suite (**Recall@K** & **MRR**).
- **Hexagonal Architecture (Ports & Adapters)**: domain and RAG logic depend only on port interfaces, enabling smooth migration from local development (**AWS Emulator** S3 + SQS) to real **AWS**, **Cloudflare**, or other providers.
- **Safe AI writes without coupling personal notes to Git**: soft-delete (`archive/`), automatic pre-overwrite snapshots (`.history/`), and SHA-256 deduplication to prevent watcher echo loops.
- **Self-hosted individual model**: zero personal notes committed in the repository; `namespace` column included in persistence tables to avoid blocking future multi-tenancy.

### Out of Scope (v1)
- **AI dotfiles / skills / bot setups** (e.g., `orca-dev-flow-bots`, personal `SKILL.md` bundles): maintained in a separate `npx`-installable project.
- **In-server LLM answer generation**: the MCP server focuses on retrieval and note management; synthesis is handled by the connected AI client.
- **Multi-tenant authentication / OAuth**: deferred to cloud deployment phase.

---

## 2. High-Level System Architecture

```mermaid
flowchart LR
    subgraph Clients["AI Clients & Human"]
        Human["Human (Editor / Obsidian)"]
        CC["Claude Code"]
        AGY["Antigravity"]
        Orca["Orca"]
    end

    subgraph Runtime["SecondBrain Runtime (TypeScript / Node 24)"]
        MCP["mcp-server (stateless)\nstdio & Streamable HTTP"]
        Worker["worker (single instance)\nFS Watcher + Reconciler + Consumer"]
    end

    subgraph LocalFS["Local Disk (Outside Repo)"]
        Vault["VAULT_PATH (*.md)\n+ .history/"]
    end

    subgraph Infra["Local Infra (docker-compose) / Cloud"]
        PG["PostgreSQL + pgvector\n(notes, chunks, FTS, HNSW, sync_state)"]
        AWS["AWS Emulator (dev) / AWS (prod)\nS3 (StoragePort) + SQS (QueuePort)"]
        OR["OpenRouter API\n(EmbeddingPort)"]
    end

    Human -->|edit .md| Vault
    CC & AGY & Orca -->|MCP tools| MCP

    MCP -->|read/write + .history| Vault
    MCP -->|upload blob| AWS
    MCP -->|enqueue index job| AWS
    MCP -->|hybrid query / list| PG
    MCP -->|embed query| OR

    Vault -->|OS FS events + startup scan| Worker
    Worker -->|sync blob & consume job| AWS
    Worker -->|embed chunks| OR
    Worker -->|upsert notes & chunks| PG
```

### Process Topology (Why Two Entrypoints?)
Local MCP clients using `stdio` each spawn their own server process. Running a filesystem watcher or queue consumer inside the MCP server process would create duplicate watchers and race conditions when Claude Code, Antigravity, and Orca run simultaneously.

Therefore, the runtime splits into two entrypoints sharing the same core modules:
1. **`worker` (single instance)**: runs the OS filesystem watcher (`chokidar` with debounce), performs startup reconciliation (`mtime` + SHA-256 hash), mirrors changes to `StoragePort`, and polls `QueuePort` to chunk, embed, and upsert into `VectorSearchPort`.
2. **`mcp-server` (stateless)**: exposes the 7 MCP tools over **`stdio`** (for local clients today) and **Streamable HTTP** (`http://localhost:<port>/mcp`, matching cloud deployment). Runs no watcher and no background consumer.

---

## 3. Hexagonal Architecture (Ports & Adapters)

```mermaid
flowchart TD
    subgraph Driving["Driving Adapters (Entrypoints)"]
        McpStdio["MCP stdio Adapter"]
        McpHttp["MCP Streamable HTTP Adapter"]
        FsWatcher["OS Filesystem Watcher (chokidar)"]
        QueueWorker["Queue Consumer Loop"]
        CliEval["CLI: evals / reindex / bootstrap"]
    end

    subgraph Core["Application & Domain Core (Zero Infra Imports)"]
        UseCases["Use Cases:\nSearchNotes, ExplainSearch, ReadNote,\nWriteNote, PatchNote, ListNotes,\nArchiveNote, IndexNote, ReconcileVault"]
        Domain["Domain:\nNote, Frontmatter, WikilinkParser,\nMarkdownChunker, RrfFusion, Hash"]
    end

    subgraph Ports["Driven Ports (Interfaces)"]
        P_Vault["VaultPort"]
        P_Storage["StoragePort"]
        P_Queue["QueuePort"]
        P_Embed["EmbeddingPort"]
        P_Search["VectorSearchPort"]
    end

    subgraph Driven["Driven Adapters (Swappable Implementations)"]
        A_Vault["LocalFilesystemVaultAdapter"]
        A_Storage["AwsS3StorageAdapter\n(future: CloudflareR2Adapter)"]
        A_Queue["AwsSqsQueueAdapter\n(future: CloudflareQueueAdapter)"]
        A_Embed["OpenRouterEmbeddingAdapter\n(future: Ollama / Bedrock / OpenAI)"]
        A_Search["PostgresPgvectorAdapter\n(future: Vectorize / Qdrant)"]
    end

    Driving --> UseCases
    UseCases --> Domain
    UseCases --> Ports
    Ports -. implemented by .- Driven
```

### Core Port Contracts

```ts
export interface VaultPort {
  read(relativePath: string): Promise<VaultFile | null>;
  write(relativePath: string, content: string, options?: { snapshot?: boolean }): Promise<WriteResult>;
  archive(relativePath: string): Promise<{ archivedPath: string }>;
  listFiles(): Promise<VaultFileMeta[]>;
}

export interface StoragePort {
  putObject(key: string, body: string, contentHash: string): Promise<void>;
  getObject(key: string): Promise<string | null>;
  deleteObject(key: string): Promise<void>;
}

export interface QueuePort {
  enqueue(message: IndexJobMessage): Promise<void>;
  receive(maxMessages: number, waitTimeSeconds: number): Promise<QueuedMessage<IndexJobMessage>[]>;
  ack(receiptHandle: string): Promise<void>;
}

export interface EmbeddingPort {
  readonly modelId: string;
  embed(texts: string[]): Promise<number[][]>;
}

export interface VectorSearchPort {
  getIndexMetadata(namespace: string): Promise<IndexMetadata | null>;
  ensureIndexMetadata(namespace: string, modelId: string, dimensions: number): Promise<void>;
  getSyncState(namespace: string, path: string): Promise<SyncState | null>;
  upsertNoteAndChunks(input: UpsertIndexedNoteInput): Promise<void>;
  deleteNote(namespace: string, path: string): Promise<void>;
  hybridSearch(query: HybridSearchQuery): Promise<HybridSearchResult[]>;
  listNotes(filter: ListNotesFilter): Promise<NoteSummary[]>;
}
```

> **Swapping providers:** Changing from AWS (S3 + SQS) to Cloudflare (R2 + Queues) or from OpenRouter to Ollama/Bedrock only requires implementing the corresponding adapter in `src/adapters/` and wiring it in the composition root (`src/config/container.ts`). Domain and application code remain untouched.

---

## 4. Repository Layout

```text
SecondBrain/
├── ARCHITECTURE.md
├── ROADMAP.md
├── docker-compose.yml
├── docker/
│   └── aws-emulator.Dockerfile     # Builds official AWS Emulator RPM on AL2023-minimal
├── .env.example
├── package.json
├── tsconfig.json
├── migrations/
│   └── 001_initial_schema.sql
├── src/
│   ├── domain/
│   │   ├── note.ts                 # Note entity, frontmatter validation, domain enum
│   │   ├── frontmatter.ts          # YAML frontmatter parse/serialize + defaults
│   │   ├── wikilinks.ts            # [[wikilink]] extraction
│   │   ├── chunker.ts              # Markdown-aware heading chunker + contextual prefix
│   │   ├── rrf.ts                  # Reciprocal Rank Fusion pure math
│   │   └── hash.ts                 # SHA-256 content hashing
│   ├── ports/
│   │   ├── vault.port.ts
│   │   ├── storage.port.ts
│   │   ├── queue.port.ts
│   │   ├── embedding.port.ts
│   │   └── vector-search.port.ts
│   ├── application/
│   │   ├── write-note.use-case.ts
│   │   ├── patch-note.use-case.ts
│   │   ├── read-note.use-case.ts
│   │   ├── list-notes.use-case.ts
│   │   ├── archive-note.use-case.ts
│   │   ├── search-notes.use-case.ts
│   │   ├── index-note.use-case.ts
│   │   └── reconcile-vault.use-case.ts
│   ├── adapters/
│   │   ├── vault/local-fs.adapter.ts
│   │   ├── storage/aws-s3.adapter.ts
│   │   ├── queue/aws-sqs.adapter.ts
│   │   ├── embedding/openrouter.adapter.ts
│   │   ├── search/postgres-pgvector.adapter.ts
│   │   ├── watcher/chokidar.watcher.ts
│   │   └── mcp/
│   │       ├── server.ts           # Registers the 7 MCP tools
│   │       ├── stdio.transport.ts
│   │       └── http.transport.ts
│   ├── config/
│   │   ├── env.ts                  # Validated environment config (Zod)
│   │   └── container.ts            # Dependency injection / adapter wiring
│   └── entrypoints/
│       ├── mcp-stdio.ts
│       ├── mcp-http.ts
│       ├── worker.ts
│       └── cli.ts                  # bootstrap-aws, reindex, eval
└── tests/
    ├── unit/                       # Domain & use-case unit tests
    ├── integration/                # Postgres + AWS Emulator end-to-end tests
    ├── evals/
    │   ├── dataset.json            # Queries + expected relevant note paths
    │   └── run-eval.ts             # Computes Recall@K and MRR
    └── fixtures/
        └── sample-vault/           # Synthetic tech, travel, wishlist, project notes
```

---

## 5. Vault Structure, Frontmatter & Safety

### Directory Convention (Inside `VAULT_PATH`, Outside Git Repo)

```text
<VAULT_PATH>/
├── tech/                  # Architecture, coding references, learnings
├── projects/              # Active & past project notes
├── personal/
│   ├── travel/            # Trip research, itineraries, restaurants, budgets
│   └── wishlist/          # Product comparisons, links, target prices
├── inbox/                 # Quick unsorted captures
├── archive/               # Soft-deleted notes (excluded from active RAG index)
└── .history/              # Pre-overwrite snapshots created by MCP writes (excluded from index)
```

### Standardized YAML Frontmatter

Every note uses lightweight YAML frontmatter. When a human creates a plain `.md` file without frontmatter, the parser infers sensible defaults (`title` from first `# Heading` or filename, `domain` from top-level folder, `status: active`).

```yaml
---
title: Japan Trip — Tokyo & Kyoto Research
domain: personal/travel
tags: [japan, food, itinerary]
status: active # active | draft | completed | archived
updated_at: 2026-12-06T21:00:00Z
---
```

Optional starter templates (`travel`, `wishlist`, `decision`, `note`) are available as helpers when creating structured notes, without restricting free-form Markdown.

### Write Safety & Echo-Loop Prevention

```mermaid
sequenceDiagram
    participant AI as AI Client
    participant MCP as mcp-server
    participant FS as VAULT_PATH + .history/
    participant W as worker (chokidar)
    participant AWS as S3 + SQS
    participant PG as Postgres + pgvector

    AI->>MCP: write_note / patch_note
    MCP->>FS: Save old version to .history/<path>/<timestamp>.md
    MCP->>FS: Write new content (atomic temp + rename)
    MCP->>PG: Record pending hash (SHA-256) in sync_state
    MCP->>AWS: PutObject(S3) + SendMessage(SQS, hash)
    FS-->>W: OS inotify/FSEvents change event
    W->>W: Compute SHA-256 of file on disk
    W->>PG: Compare with sync_state.content_hash
    Note over W: Hash matches -> ignore echo (no duplicate job)
    AWS-->>W: Consume SQS job
    W->>PG: Chunk + Embed + Upsert note_chunks + mark indexed
```

- **Human edits while worker is running**: `chokidar` (500 ms debounce) computes SHA-256 -> hash differs from `sync_state` -> uploads to `StoragePort` (S3) and enqueues an index job on `QueuePort` (SQS).
- **Human edits while worker was stopped**: startup reconciliation walks `VAULT_PATH`, compares `mtime`/SHA-256 against `sync_state`, and enqueues jobs only for added, modified, or deleted files.
- **Soft-delete (`archive_note`)**: moves `<path>` to `archive/<path>`, marks `status: archived`, deletes active vectors/chunks from `pgvector`, and removes the active object from S3 (or moves under `archive/`).

---

## 6. Local Infrastructure (`docker-compose.yml`)

### Services
1. **`postgres`** (`pgvector/pgvector:pg17`): persistent Docker volume storing notes metadata, `tsvector` FTS columns, HNSW vector indexes, `index_metadata`, and `sync_state`.
2. **`aws-emulator`** (built from `docker/aws-emulator.Dockerfile` using `public.ecr.aws/amazonlinux/amazonlinux:2023-minimal` + official AWS Emulator RPM, listening on port `9297`): emulates S3 and SQS APIs locally against official AWS SDKs.
   - Because AWS Emulator stores all state **in memory**, the `worker` (and `cli bootstrap-aws`) runs an idempotent bootstrap on startup: ensures the S3 bucket and SQS queue exist, and startup reconciliation re-populates S3 from durable `VAULT_PATH` if the emulator was restarted.

### Key Environment Variables (`.env.example`)
```env
VAULT_PATH=/path/to/your/SecondBrainVault
DEFAULT_NAMESPACE=default

DATABASE_URL=postgresql://secondbrain:secondbrain@localhost:5432/secondbrain

STORAGE_ADAPTER=aws-s3
QUEUE_ADAPTER=aws-sqs
AWS_REGION=us-east-1
AWS_ENDPOINT_URL=https://127.0.0.1:9297
AWS_ACCESS_KEY_ID=test
AWS_SECRET_ACCESS_KEY=test
S3_BUCKET=second-brain-notes
SQS_QUEUE_NAME=second-brain-index-jobs

EMBEDDING_ADAPTER=openrouter
OPENROUTER_API_KEY=sk-or-...
EMBEDDING_MODEL=nvidia/nemotron-3.5-embed-1b:free
EMBEDDING_DIMENSIONS=2048

MCP_HTTP_PORT=3333
```

> **Note on `pgvector` dimensions:** Standard `vector` HNSW indexes in `pgvector` support up to 2,000 dimensions, while `halfvec` HNSW indexes support up to 4,000 dimensions. During Phase 2 we will verify the exact vector length returned by `nvidia/nemotron-3.5-embed-1b:free` (or `nvidia/nemotron-3-embed-1b:free`) and select `vector(D)` vs. `halfvec(D)` accordingly. Switching embedding models updates `index_metadata` and triggers a clean `cli reindex`.

---

## 7. Database Schema (PostgreSQL + `pgvector`)

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE index_metadata (
  namespace        TEXT PRIMARY KEY,
  embedding_model  TEXT NOT NULL,
  dimensions       INTEGER NOT NULL,
  chunk_strategy   TEXT NOT NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE notes (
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

CREATE TABLE note_chunks (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id          UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  namespace        TEXT NOT NULL DEFAULT 'default',
  chunk_index      INTEGER NOT NULL,
  heading_path     TEXT NOT NULL,       -- e.g. "Japan Trip > Kyoto > Restaurants"
  content          TEXT NOT NULL,       -- Raw chunk text
  contextual_text  TEXT NOT NULL,       -- Prefixed with title/domain/heading_path
  token_estimate   INTEGER NOT NULL,
  fts              TSVECTOR GENERATED ALWAYS AS (
                     to_tsvector('simple', coalesce(heading_path, '') || ' ' || content)
                   ) STORED,
  embedding        halfvec(2048),       -- Exact dim/type locked on model verification
  UNIQUE (note_id, chunk_index)
);

CREATE TABLE sync_state (
  namespace        TEXT NOT NULL DEFAULT 'default',
  path             TEXT NOT NULL,
  content_hash     TEXT NOT NULL,
  file_mtime_ms    BIGINT NOT NULL,
  state            TEXT NOT NULL,       -- pending | indexed | failed
  last_error       TEXT,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (namespace, path)
);

-- Indexes
CREATE INDEX idx_notes_namespace_domain ON notes (namespace, domain);
CREATE INDEX idx_notes_tags_gin         ON notes USING GIN (tags);
CREATE INDEX idx_chunks_fts_gin         ON note_chunks USING GIN (fts);
CREATE INDEX idx_chunks_embedding_hnsw  ON note_chunks USING hnsw (embedding halfvec_cosine_ops);
```

*(Using `'simple'` text search configuration initially avoids single-language stemming bias across mixed PT-BR + EN notes, while keeping the door open for language-aware FTS tuning later.)*

---

## 8. Observable RAG Pipeline (4 Pillars)

### 1. Markdown-Aware Chunking + Contextual Prefix
1. Parse YAML frontmatter and strip it from the body.
2. Split Markdown structurally by heading hierarchy (`#`, `##`, `###`), tracking the breadcrumb path (e.g., `Japan Trip > Kyoto > Restaurants`).
3. If a section exceeds `maxChunkChars` (default ~1,500 chars / ~350–400 tokens), split on paragraph/list boundaries with configurable `overlapChars` (default ~200 chars), never splitting mid-code-fence when avoidable.
4. Prepend a lightweight **contextual header** to form `contextual_text` before embedding:
   ```text
   Title: Japan Trip — Tokyo & Kyoto Research
   Domain: personal/travel | Tags: japan, food, itinerary
   Section: Kyoto > Restaurants
   ---
   <chunk content>
   ```
   This dramatically improves retrieval for short bullet items (common in wishlists and travel lists) that lack context on their own.

### 2. Hybrid Search + Reciprocal Rank Fusion (RRF)
Each query runs two independent ranked candidate retrievals filtered by `namespace`, `status = 'active'`, and optional `domain` / `tags` filters:
- **Vector search**: top `N` (e.g. 20) chunks ordered by cosine distance (`embedding <=> $query_embedding`).
- **Lexical search**: top `N` (e.g. 20) chunks ordered by `ts_rank_cd(fts, plainto_tsquery('simple', $query))`.

The two ranked lists are fused in TypeScript (or SQL CTE) using **RRF** ($k = 60$):
$$\text{RRF}(c) = \frac{1}{k + \text{rank}_{\text{vector}}(c)} + \frac{1}{k + \text{rank}_{\text{fts}}(c)}$$

Keeping RRF explicit lets you inspect and experiment with weights, candidate pool sizes (`N`), and $k$ values directly.

### 3. Observability (`explain_search`)
Returns the exact diagnostics per chunk:
- `notePath`, `headingPath`, `chunkIndex`, `excerpt`
- `vectorRank`, `cosineSimilarity`
- `ftsRank`, `ftsScore`
- `rrfScore` (final rank)
- `timingMs` (`embedMs`, `dbMs`, `totalMs`)

### 4. Automated Retrieval Evaluation (`tests/evals/`)
A dataset of curated queries against `tests/fixtures/sample-vault/` (spanning tech, travel, wishlist, and project notes), each specifying expected relevant note paths. Running `npm run eval` indexes the fixture vault and reports:
- **Recall@3**, **Recall@5**
- **MRR (Mean Reciprocal Rank)**
- Comparison of **Vector-only** vs. **FTS-only** vs. **Hybrid RRF** — so you can measure real impact whenever you tune chunking, overlap, or embedding models.

---

## 9. MCP Tools Contract (v1)

| Tool | Inputs | Behavior & Side Effects |
|---|---|---|
| `search_notes` | `query`, `domain?`, `tags?`, `status?` (default `active`), `limit?` (default `5`) | Embeds query, runs hybrid RRF search, returns ranked chunks with note path, title, heading path, and metadata. |
| `explain_search` | Same as `search_notes` | Same pipeline as `search_notes`, plus per-chunk vector/FTS/RRF ranks, raw scores, and stage timings. |
| `read_note` | `path` | Reads full note content, parsed frontmatter, and `contentHash` from `VaultPort`. |
| `write_note` | `path`, `content`, `frontmatter?`, `overwrite?` (default `true`) | Validates path (prevents path traversal & `.history/`/`archive/` misuse), snapshots existing file to `.history/` if overwriting, writes atomically, updates `sync_state`, uploads to `StoragePort`, enqueues `QueuePort` job. |
| `patch_note` | `path`, `heading`, `content`, `mode` (`append` \| `replace`) | Locates or creates a Markdown heading section, applies the edit without rewriting unrelated sections, snapshots previous version to `.history/`, and triggers reindexing. |
| `list_notes` | `domain?`, `tags?`, `status?`, `limit?` | Queries `notes` table by metadata without calling the embedding API. |
| `archive_note` | `path` | Moves file to `archive/<path>`, marks archived, deletes active chunks from `pgvector`, and removes active blob from `StoragePort`. |

---

## 10. Cloud Migration Path

Because all I/O sits behind Hexagonal Ports, moving from local development to cloud is an adapter swap:

| Concern | Local Dev (v1) | AWS Production | Cloudflare Production (Alternative) |
|---|---|---|---|
| **MCP Server** | `mcp-stdio` / `mcp-http` | ECS Fargate / Lambda (Streamable HTTP + OAuth) | Cloudflare Workers (Streamable HTTP + OAuth) |
| **StoragePort** | `AwsS3Adapter` -> AWS Emulator | `AwsS3Adapter` -> Real Amazon S3 | `CloudflareR2Adapter` -> R2 |
| **QueuePort** | `AwsSqsAdapter` -> AWS Emulator | `AwsSqsAdapter` -> Real Amazon SQS | `CloudflareQueueAdapter` -> Queues |
| **EmbeddingPort** | `OpenRouterEmbeddingAdapter` | `OpenRouter` or `AwsBedrockEmbeddingAdapter` | `OpenRouter` or `WorkersAiEmbeddingAdapter` |
| **VectorSearchPort** | `PostgresPgvectorAdapter` (Docker) | `PostgresPgvectorAdapter` (RDS / Aurora / Neon) | `CloudflareVectorizeD1Adapter` |
| **Local Folder Sync** | `worker` (`chokidar` -> S3/SQS) | Optional local sync CLI -> S3 | Optional local sync CLI -> R2 |

---

## 11. Decision Log (Summary)

- **Pure Second Brain repo**: AI setups (`orca-dev-flow-bots`, skills) live in a separate `npx` repo to avoid mixing executable dotfiles with personal knowledge.
- **No Git coupling on notes**: `VAULT_PATH` lives outside the repo so the codebase is shareable; safety is handled by `archive/` soft-delete and `.history/` snapshots.
- **PostgreSQL + `pgvector`**: single persistent container covering structured metadata, FTS, and vector HNSW search, enabling transparent RRF hybrid retrieval.
- **Hexagonal Architecture + AWS Emulator**: validates real AWS SDK flows (S3 + SQS) locally while keeping cloud providers and embedding models swappable.
- **OpenRouter `:free` embeddings in v1**: zero-cost, zero extra Docker container, with batching/backoff and tracked dimensions so switching models later is clean.
- **Two-process topology (`worker` + stateless `mcp-server`)**: prevents duplicate filesystem watchers and queue consumers across concurrent local AI clients (Orca, Claude Code, Antigravity).
