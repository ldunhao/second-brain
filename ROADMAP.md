# SecondBrain — Phased Implementation Roadmap

This roadmap breaks [ARCHITECTURE.md](./ARCHITECTURE.md) into small, verifiable phases. Each phase produces working, testable code and ends with a clear verification gate.

---

## Phase 1 — Project Scaffold, Domain Core & Fixture Vault
**Goal:** Establish the TypeScript project, Hexagonal folder layout, pure domain logic, and synthetic test vault (zero external services required yet).

### Deliverables
- `package.json`, `tsconfig.json`, `.env.example`, `.gitignore`, Vitest test setup, ESLint/formatter config.
- `src/domain/`:
  - `frontmatter.ts`: parse/serialize YAML frontmatter + default inference for plain `.md` files.
  - `wikilinks.ts`: extract `[[wikilink]]` targets.
  - `hash.ts`: SHA-256 helper.
  - `chunker.ts`: Markdown-aware heading chunker with configurable `maxChunkChars`, `overlapChars`, and contextual prefix builder.
  - `rrf.ts`: Reciprocal Rank Fusion pure scoring & ranking function.
  - `note.ts`: path validation (blocks traversal, `.history/`, invalid paths) and domain helpers.
- `src/ports/`: TypeScript interfaces for `VaultPort`, `StoragePort`, `QueuePort`, `EmbeddingPort`, `VectorSearchPort`.
- `tests/fixtures/sample-vault/`: 8–12 synthetic notes covering `tech/`, `projects/`, `personal/travel/`, and `personal/wishlist/`.
- Unit tests (`tests/unit/`) covering frontmatter parsing, path validation, Markdown chunking (headings, code fences, overlap, contextual headers), and RRF math.

### Verification
- `npm test` passes all domain unit tests.
- `npm run typecheck` passes with strict TypeScript.

---

## Phase 2 — Local Infrastructure (`docker-compose`) & Driven Adapters
**Goal:** Bring up PostgreSQL + `pgvector` and AWS Emulator locally, verify live OpenRouter embedding dimensions, and implement all 5 driven adapters.

### Deliverables
- `docker/aws-emulator.Dockerfile` + `docker-compose.yml` (`postgres` with `pgvector/pgvector:pg17` + `aws-emulator`).
- `migrations/001_initial_schema.sql` + migration runner script.
- Verify exact vector dimensions returned by `nvidia/nemotron-3.5-embed-1b:free` (or `nvidia/nemotron-3-embed-1b:free`) and finalize `vector(D)` / `halfvec(D)` column in migration.
- Driven adapters (`src/adapters/`):
  - `vault/local-fs.adapter.ts`: atomic read/write, `.history/` pre-overwrite snapshots, `archive/` soft-delete, directory walk excluding `.history/` and `archive/`.
  - `storage/aws-s3.adapter.ts`: S3 client configured for `AWS_ENDPOINT_URL` (AWS Emulator in dev / real S3 in prod) + idempotent bucket bootstrap.
  - `queue/aws-sqs.adapter.ts`: SQS client + idempotent queue bootstrap + long-polling receive/ack.
  - `embedding/openrouter.adapter.ts`: `POST /api/v1/embeddings` with batching, exponential backoff on 429/5xx, and dimension validation.
  - `search/postgres-pgvector.adapter.ts`: `notes`, `note_chunks`, `sync_state`, `index_metadata`, and hybrid retrieval queries (cosine HNSW + `tsvector` FTS).
- Integration tests (`tests/integration/`) running against Docker Postgres + AWS Emulator (using a deterministic stub for `EmbeddingPort` in CI and optional live smoke test for OpenRouter).

### Verification
- `docker compose up -d` starts Postgres + AWS Emulator cleanly.
- `npm run cli -- bootstrap-aws` creates bucket + queue idempotently.
- Integration tests pass end-to-end against Postgres + AWS Emulator.

---

## Phase 3 — Application Use Cases, Filesystem Watcher & Background Worker
**Goal:** Wire the complete ingestion & synchronization loop (OS filesystem events + startup reconciliation + S3 + SQS + `pgvector` + SHA-256 echo-loop prevention).

### Deliverables
- `src/application/` use cases:
  - `write-note.use-case.ts` & `patch-note.use-case.ts` (heading-level append/replace).
  - `read-note.use-case.ts`, `list-notes.use-case.ts`, `archive-note.use-case.ts`.
  - `search-notes.use-case.ts` (supports both normal search and `explain` diagnostics with timings).
  - `index-note.use-case.ts` (chunk -> embed -> upsert `notes` + `note_chunks` -> update `sync_state`).
  - `reconcile-vault.use-case.ts` (startup scan comparing `mtime`/SHA-256 against `sync_state`; handles added, modified, and deleted notes).
- `src/adapters/watcher/chokidar.watcher.ts`: debounced OS filesystem watcher (`inotify`/`FSEvents`/`ReadDirectoryChangesW`) with SHA-256 deduplication.
- `src/entrypoints/worker.ts`: runs AWS bootstrap -> startup reconciliation -> starts `chokidar` watcher + SQS consumer loop with graceful shutdown (`SIGINT`/`SIGTERM`).
- `src/entrypoints/cli.ts`: `bootstrap-aws`, `reindex` (full rebuild on model/chunking change), and `reconcile`.

### Verification
- Editing a `.md` file manually inside `VAULT_PATH` automatically syncs to S3, enqueues SQS, chunks, embeds, and updates Postgres within seconds.
- Editing a `.md` file while `worker` is stopped gets picked up automatically on next `worker` start.
- Writing via `WriteNoteUseCase` creates a `.history/` snapshot on overwrite and does **not** trigger duplicate reindexing from `chokidar`.

---

## Phase 4 — MCP Server (`stdio` + Streamable HTTP) & Client Setup
**Goal:** Expose the 7 MCP tools to Claude Code, Antigravity, and Orca via stateless `mcp-server` entrypoints.

### Deliverables
- `src/adapters/mcp/server.ts`: registers all 7 tools (`search_notes`, `explain_search`, `read_note`, `write_note`, `patch_note`, `list_notes`, `archive_note`) with Zod input validation and structured error responses.
- `src/entrypoints/mcp-stdio.ts`: stateless `stdio` MCP server for local clients.
- `src/entrypoints/mcp-http.ts`: stateless Streamable HTTP MCP server (`http://localhost:<port>/mcp`) ready for cloud deployment.
- `README.md` with clear setup instructions and client configuration snippets for Claude Code, Antigravity (`mcp_config.json`), and Orca.

### Verification
- End-to-end test invoking all 7 tools over MCP client transport (`stdio` and Streamable HTTP).
- Live test connecting Antigravity / Claude Code to `SecondBrain`, creating a travel or wishlist note via `write_note`/`patch_note`, and retrieving it via `search_notes` and `explain_search`.

---

## Phase 5 — RAG Evaluation Suite & Learning Lab
**Goal:** Build the measurable RAG evaluation loop so you can experiment with chunking, overlap, RRF weights, and embedding models with objective metrics.

### Deliverables
- `tests/evals/dataset.json`: 15–25 realistic queries over `tests/fixtures/sample-vault/` (exact keyword queries, paraphrased semantic queries, domain-filtered queries, and tricky multi-section notes).
- `tests/evals/run-eval.ts`: indexes fixture vault, runs each query in three modes (**FTS-only**, **Vector-only**, **Hybrid RRF**), and prints a clean comparison table of **Recall@3**, **Recall@5**, and **MRR**.
- `npm run eval` script and short guide in `README.md` explaining how to run experiments (e.g., comparing chunk sizes, turning contextual prefixes on/off, or swapping embedding models).

### Verification
- `npm run eval` outputs reproducible Recall@K and MRR metrics comparing FTS-only, Vector-only, and Hybrid RRF.

---

## Future (Post-v1 / Cloud Phase)
- Deploy `mcp-http` + `worker` to AWS (ECS/Lambda + real S3/SQS + RDS/Neon `pgvector`) or swap adapters for Cloudflare (Workers + R2 + Queues + Vectorize/D1).
- Add OAuth 2.1 authentication for remote multi-client access (Claude Web/Mobile, ChatGPT).
- Optional local sync daemon pushing/pulling `VAULT_PATH` against remote S3/R2.
- Optional `OllamaEmbeddingAdapter` / `AwsBedrockEmbeddingAdapter` and reranker stage (`RerankerPort`) for advanced RAG experiments.
