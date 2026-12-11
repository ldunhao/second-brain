import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FakeEmbeddingAdapter } from "../../src/adapters/embedding/fake.adapter.js";
import { OpenRouterEmbeddingAdapter } from "../../src/adapters/embedding/openrouter.adapter.js";
import { PostgresPgvectorAdapter } from "../../src/adapters/search/postgres-pgvector.adapter.js";
import { LocalFilesystemVaultAdapter } from "../../src/adapters/vault/local-fs.adapter.js";
import { IndexNoteUseCase, SearchNotesUseCase } from "../../src/application/index.js";
import { loadConfig } from "../../src/config/env.js";
import { runMigrations } from "../../src/config/migrate.js";
import type { NoteStatus } from "../../src/domain/index.js";
import type { EmbeddingPort, StoragePort } from "../../src/ports/index.js";
import {
  recallAtK,
  reciprocalRank,
  summarizeEvalMode,
  type QueryEvalResult,
} from "./metrics.js";

interface EvalCase {
  id: string;
  query: string;
  domain?: string;
  tags?: string[];
  status?: NoteStatus;
  expectedPaths: string[];
}

class NoopStorageAdapter implements StoragePort {
  async ensureReady(): Promise<void> {}
  async putObject(): Promise<void> {}
  async getObject(): Promise<string | null> {
    return null;
  }
  async deleteObject(): Promise<void> {}
}

async function main(): Promise<void> {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const fixtureVaultPath = path.resolve(dir, "../fixtures/sample-vault");
  const datasetPath = path.resolve(dir, "dataset.json");

  const config = loadConfig();
  const useLiveOpenRouter =
    config.EMBEDDING_ADAPTER === "openrouter" && Boolean(config.OPENROUTER_API_KEY);

  const embedder: EmbeddingPort = useLiveOpenRouter
    ? new OpenRouterEmbeddingAdapter({
        apiKey: config.OPENROUTER_API_KEY!,
        modelId: config.EMBEDDING_MODEL,
        baseUrl: config.OPENROUTER_BASE_URL,
        batchSize: config.EMBEDDING_BATCH_SIZE,
      })
    : new FakeEmbeddingAdapter(config.EMBEDDING_DIMENSIONS);

  console.log(
    `\n[eval] Embedder: ${embedder.modelId} (${useLiveOpenRouter ? "LIVE OpenRouter" : "OFFLINE FakeEmbeddingAdapter — set OPENROUTER_API_KEY for live semantic evals"})`,
  );

  await runMigrations({
    databaseUrl: config.DATABASE_URL,
    embeddingDimensions: config.EMBEDDING_DIMENSIONS,
  });

  const evalNamespace = `eval-${Date.now()}`;
  const vault = new LocalFilesystemVaultAdapter(fixtureVaultPath);
  const search = new PostgresPgvectorAdapter(config.DATABASE_URL);
  const indexer = new IndexNoteUseCase(vault, new NoopStorageAdapter(), embedder, search, {
    maxChunkChars: config.CHUNK_MAX_CHARS,
    overlapChars: config.CHUNK_OVERLAP_CHARS,
  });
  const searcher = new SearchNotesUseCase(embedder, search, config.RRF_K);

  try {
    const files = await vault.listFiles();
    console.log(`[eval] Indexing ${files.length} fixture notes into namespace "${evalNamespace}"...`);
    for (const file of files) {
      await indexer.execute(
        {
          type: "upsert",
          namespace: evalNamespace,
          path: file.path,
          enqueuedAt: new Date().toISOString(),
        },
        { force: true },
      );
    }

    const dataset = JSON.parse(await readFile(datasetPath, "utf8")) as EvalCase[];
    const modes: ("fts" | "vector" | "hybrid")[] = ["fts", "vector", "hybrid"];

    const summaries = [];
    for (const mode of modes) {
      const modeResults: QueryEvalResult[] = [];
      for (const tc of dataset) {
        const res = await searcher.execute({
          namespace: evalNamespace,
          query: tc.query,
          mode,
          limit: 5,
          ...(tc.domain ? { domain: tc.domain } : {}),
          ...(tc.tags ? { tags: tc.tags } : {}),
          ...(tc.status ? { status: tc.status } : {}),
        });

        const retrievedPaths = res.results.map((r) => r.notePath);
        modeResults.push({
          id: tc.id,
          query: tc.query,
          expectedPaths: tc.expectedPaths,
          retrievedPaths,
          recallAt3: recallAtK(retrievedPaths, tc.expectedPaths, 3),
          recallAt5: recallAtK(retrievedPaths, tc.expectedPaths, 5),
          rr: reciprocalRank(retrievedPaths, tc.expectedPaths),
          latencyMs: res.timings.totalMs,
        });
      }
      summaries.push(summarizeEvalMode(mode, modeResults));
    }

    console.log("\n=== RAG Retrieval Evaluation Summary ===");
    console.table(
      summaries.map((s) => ({
        Mode: s.mode.toUpperCase(),
        Queries: s.queries,
        "Recall@3": `${(s.recallAt3 * 100).toFixed(1)}%`,
        "Recall@5": `${(s.recallAt5 * 100).toFixed(1)}%`,
        MRR: s.mrr.toFixed(3),
        "Avg Latency (ms)": s.avgLatencyMs.toFixed(2),
        "Misses@3": s.misses.length,
      })),
    );

    const hybrid = summaries.find((s) => s.mode === "hybrid");
    if (hybrid && hybrid.misses.length > 0) {
      console.log("Hybrid RRF Misses@3:");
      for (const miss of hybrid.misses) {
        console.log(`  - [${miss.id}] "${miss.query}" | expected=${miss.expected.join(",")} | got=${miss.top3.join(",")}`);
      }
    }
  } finally {
    const states = await search.listSyncStates(evalNamespace);
    for (const st of states) {
      await search.deleteNote(evalNamespace, st.path).catch(() => {});
    }
    await search.close();
  }
}

main().catch((err) => {
  console.error("[eval] Failed:", err);
  process.exit(1);
});
