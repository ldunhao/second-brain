import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeEmbeddingAdapter } from "../../src/adapters/embedding/fake.adapter.js";
import { AwsSqsQueueAdapter } from "../../src/adapters/queue/aws-sqs.adapter.js";
import { PostgresPgvectorAdapter } from "../../src/adapters/search/postgres-pgvector.adapter.js";
import { AwsS3StorageAdapter } from "../../src/adapters/storage/aws-s3.adapter.js";
import { LocalFilesystemVaultAdapter } from "../../src/adapters/vault/local-fs.adapter.js";
import { loadConfig } from "../../src/config/env.js";
import { runMigrations } from "../../src/config/migrate.js";
import { chunkMarkdownNote, parseNoteMarkdown } from "../../src/domain/index.js";

const TEST_NAMESPACE = `test-adapters-${Date.now()}`;

describe("Driven Adapters Integration (Filesystem, AWS Emulator S3/SQS, Postgres+pgvector)", () => {
  const config = loadConfig({
    EMBEDDING_ADAPTER: "fake",
    AWS_ENDPOINT_URL: process.env.AWS_ENDPOINT_URL ?? "https://127.0.0.1:9297",
    AWS_CA_BUNDLE: process.env.AWS_CA_BUNDLE ?? "./.aws-emulator/9297/ca.pem",
    AWS_SHARED_CREDENTIALS_FILE:
      process.env.AWS_SHARED_CREDENTIALS_FILE ?? "./.aws-emulator/9297/emulator_credentials",
    S3_BUCKET: `sb-test-${Date.now()}`,
    SQS_QUEUE_NAME: `sb-queue-${Date.now()}`,
  });

  let tmpVaultDir: string;
  let pgAdapter: PostgresPgvectorAdapter;

  beforeAll(async () => {
    tmpVaultDir = await mkdtemp(path.join(os.tmpdir(), "sb-vault-test-"));
    await runMigrations({
      databaseUrl: config.DATABASE_URL,
      embeddingDimensions: config.EMBEDDING_DIMENSIONS,
    });
    pgAdapter = new PostgresPgvectorAdapter(config.DATABASE_URL);
  });

  afterAll(async () => {
    await pgAdapter.deleteNote(TEST_NAMESPACE, "personal/travel/japan.md").catch(() => {});
    await pgAdapter.close();
    await rm(tmpVaultDir, { recursive: true, force: true });
  });

  it("writes, snapshots to .history/, lists, and soft-deletes in LocalFilesystemVaultAdapter", async () => {
    const vault = new LocalFilesystemVaultAdapter(tmpVaultDir);

    const first = await vault.write("personal/travel/japan.md", "# Japan\n\nTokyo\n");
    expect(first.snapshotPath).toBeUndefined();

    const second = await vault.write("personal/travel/japan.md", "# Japan\n\nTokyo + Kyoto\n");
    expect(second.snapshotPath).toMatch(/^\.history\/personal\/travel\/japan\.md\/.*\.md$/);

    const files = await vault.listFiles();
    expect(files.map((f) => f.path)).toEqual(["personal/travel/japan.md"]);

    const archived = await vault.archive("personal/travel/japan.md");
    expect(archived.archivedPath).toBe("archive/personal/travel/japan.md");

    // Archive is excluded from active listing
    expect(await vault.listFiles()).toEqual([]);

    // Snapshot file exists under .history
    const historyDir = path.join(tmpVaultDir, ".history/personal/travel/japan.md");
    const snapshots = await readdir(historyDir);
    expect(snapshots.length).toBe(1);
  });

  it("stores, reads, and deletes objects via AwsS3StorageAdapter against AWS Emulator", async () => {
    const s3 = new AwsS3StorageAdapter(config);
    await s3.ensureReady();

    const key = `${TEST_NAMESPACE}/tech/rag.md`;
    await s3.putObject(key, "# Hybrid RAG\n", "hash123");
    const fetched = await s3.getObject(key);
    expect(fetched).toBe("# Hybrid RAG\n");

    await s3.deleteObject(key);
    expect(await s3.getObject(key)).toBeNull();
  });

  it("enqueues, receives, and acknowledges messages via AwsSqsQueueAdapter against AWS Emulator", async () => {
    const sqs = new AwsSqsQueueAdapter(config);
    await sqs.ensureReady();

    await sqs.enqueue({
      type: "upsert",
      namespace: TEST_NAMESPACE,
      path: "tech/rag.md",
      contentHash: "abc123",
      enqueuedAt: new Date().toISOString(),
    });

    const received = await sqs.receive(5, 1);
    expect(received.length).toBe(1);
    expect(received[0]?.body.path).toBe("tech/rag.md");
    await sqs.ack(received[0]!.receiptHandle);

    const afterAck = await sqs.receive(5, 0);
    expect(afterAck.length).toBe(0);
  });

  it("indexes chunks and performs vector + FTS search via PostgresPgvectorAdapter", async () => {
    const embedder = new FakeEmbeddingAdapter(config.EMBEDDING_DIMENSIONS);
    const raw = `---
title: Japan Trip — Kyoto Food
domain: personal/travel
tags: [japan, food]
status: active
updated_at: 2026-12-06T10:00:00Z
---

# Japan Trip

## Kyoto Restaurants
Try Menbaka Fire Ramen and Nishiki Market skewers.
`;
    const note = parseNoteMarkdown("personal/travel/japan.md", raw);
    const chunks = chunkMarkdownNote(note);
    const vectors = await embedder.embed(chunks.map((c) => c.contextualText));

    await pgAdapter.ensureIndexMetadata(
      TEST_NAMESPACE,
      embedder.modelId,
      config.EMBEDDING_DIMENSIONS,
      "markdown-heading-v1",
    );

    await pgAdapter.upsertNoteAndChunks({
      namespace: TEST_NAMESPACE,
      path: note.path,
      metadata: note.metadata,
      wikilinks: note.wikilinks,
      contentHash: note.contentHash,
      fileMtimeMs: Date.now(),
      chunks: chunks.map((chunk, i) => ({
        ...chunk,
        embedding: vectors[i]!,
      })),
    });

    const [queryVec] = await embedder.embed(["Menbaka Fire Ramen Kyoto"]);
    const vecHits = await pgAdapter.vectorSearch(queryVec!, {
      namespace: TEST_NAMESPACE,
      domain: "personal/travel",
      status: "active",
      limit: 5,
    });
    expect(vecHits.length).toBeGreaterThan(0);
    expect(vecHits[0]?.notePath).toBe("personal/travel/japan.md");
    expect(vecHits[0]?.cosineSimilarity).toBeGreaterThan(0.2);

    const ftsHits = await pgAdapter.ftsSearch("Menbaka Ramen", {
      namespace: TEST_NAMESPACE,
      tags: ["food"],
      status: "active",
      limit: 5,
    });
    expect(ftsHits.length).toBeGreaterThan(0);
    expect(ftsHits[0]?.notePath).toBe("personal/travel/japan.md");

    const listed = await pgAdapter.listNotes({
      namespace: TEST_NAMESPACE,
      domain: "personal",
    });
    expect(listed.length).toBe(1);
    expect(listed[0]?.title).toBe("Japan Trip — Kyoto Food");
  });
});
