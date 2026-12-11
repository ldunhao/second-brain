# SecondBrain

A local-first, cloud-ready **Second Brain** built with **TypeScript (Node 24)**, **Hexagonal Architecture (Ports & Adapters)**, **PostgreSQL + `pgvector`**, **AWS Emulator (S3 + SQS)**, and **Model Context Protocol (MCP)**.

Store and search technical notes, project decisions, travel research, and wishlists as plain Markdown files on disk — editable both by you (VS Code, Obsidian, Orca) and by your AI agents (Claude Code, Antigravity, Orca).

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full design specification and [ROADMAP.md](./ROADMAP.md) for the phased plan.

---

## Quickstart

### 1. Install dependencies & configure `.env`

```bash
npm install
cp .env.example .env
```

Edit `.env`:
- Set `VAULT_PATH` to a folder **outside** this repository (e.g., `VAULT_PATH=/home/you/SecondBrainVault`).
- Set `OPENROUTER_API_KEY` to use OpenRouter embeddings (default free model: `nvidia/nemotron-3.5-embed-1b:free`), or set `EMBEDDING_ADAPTER=fake` for offline testing without an API key.

### 2. Start local infrastructure (`PostgreSQL + pgvector` & `AWS Emulator`)

```bash
mkdir -p .aws-emulator
docker compose up -d --build
```

### 3. Run database migrations & start the background worker

```bash
npm run migrate
npm run worker
```

The `worker` automatically:
1. Bootstraps the local S3 bucket and SQS queue in AWS Emulator.
2. Reconciles your `VAULT_PATH` on startup (catching edits made while stopped).
3. Watches `VAULT_PATH` with native OS filesystem events (`chokidar`) + SHA-256 deduplication.
4. Consumes SQS jobs to chunk, embed, and index notes into PostgreSQL + `pgvector`.

---

## Connecting AI Clients

### Claude Code (`stdio`)

```bash
claude mcp add -s user second-brain -- npx --prefix /path/to/second-brain tsx /path/to/second-brain/src/entrypoints/mcp-stdio.ts
```

Or build once (`npm run build`) and run compiled JS directly:

```bash
claude mcp add -s user second-brain -- node /path/to/second-brain/dist/src/entrypoints/mcp-stdio.js
```

### Antigravity (`~/.gemini/config/mcp_config.json`)

```json
{
  "mcpServers": {
    "second-brain": {
      "command": "node",
      "args": [
        "/path/to/second-brain/dist/src/entrypoints/mcp-stdio.js"
      ],
      "env": {
        "VAULT_PATH": "/home/you/SecondBrainVault"
      }
    }
  }
}
```

### Streamable HTTP (Local or Cloud-Ready)

```bash
npm run mcp:http
# Serves MCP at http://127.0.0.1:3333/mcp and health check at http://127.0.0.1:3333/health
```

---

## MCP Tools

| Tool | Purpose |
|---|---|
| `search_notes` | Hybrid RAG search (`pgvector` cosine + Postgres FTS fused via RRF) with `domain`, `tags`, and `status` filters |
| `explain_search` | Diagnostic view of `search_notes` returning separate vector/FTS ranks, raw scores, RRF score, and stage latencies |
| `read_note` | Reads full Markdown, YAML frontmatter, wikilinks, and SHA-256 content hash |
| `write_note` | Creates/overwrites a note, snapshots previous content to `.history/`, syncs to S3, and enqueues indexing |
| `patch_note` | Appends to or replaces a specific Markdown heading section without rewriting the whole note |
| `list_notes` | Lists notes filtered by `domain`, `tags`, or `status` without calling embeddings |
| `archive_note` | Soft-deletes a note to `archive/` and removes active vectors from the index |

---

## CLI & RAG Evaluation Lab

```bash
# Bootstrap S3 bucket and SQS queue manually
npm run cli -- bootstrap-aws

# Reconcile disk edits into S3/SQS
npm run cli -- reconcile

# Full rebuild of the RAG index (e.g. after changing chunking or embedding model)
npm run cli -- reindex

# Run automated RAG retrieval evals (Recall@3, Recall@5, MRR: FTS vs Vector vs Hybrid RRF)
npm run eval
```

### Running Tests

```bash
# Pure unit tests (offline, zero Docker or API key required)
npm run test:unit

# Full integration suite (requires `docker compose up -d`)
npm run test:integration

# Typecheck & build
npm run typecheck && npm run build
```
