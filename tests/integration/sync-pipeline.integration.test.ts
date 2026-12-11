import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChokidarVaultWatcher } from "../../src/adapters/watcher/chokidar.watcher.js";
import { createContainer, type AppContainer } from "../../src/config/container.js";
import { runMigrations } from "../../src/config/migrate.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("Sync Pipeline Integration (Watcher + Reconciler + Echo Suppression + SQS -> pgvector)", () => {
  const namespace = `test-sync-${Date.now()}`;
  let tmpVaultDir: string;
  let container: AppContainer;

  beforeAll(async () => {
    tmpVaultDir = await mkdtemp(path.join(os.tmpdir(), "sb-sync-test-"));
    container = createContainer({
      VAULT_PATH: tmpVaultDir,
      DEFAULT_NAMESPACE: namespace,
      EMBEDDING_ADAPTER: "fake",
      AWS_ENDPOINT_URL: process.env.AWS_ENDPOINT_URL ?? "https://127.0.0.1:9297",
      AWS_CA_BUNDLE: process.env.AWS_CA_BUNDLE ?? "./.aws-emulator/9297/ca.pem",
      AWS_SHARED_CREDENTIALS_FILE:
        process.env.AWS_SHARED_CREDENTIALS_FILE ?? "./.aws-emulator/9297/emulator_credentials",
      S3_BUCKET: `sb-sync-${Date.now()}`,
      SQS_QUEUE_NAME: `sb-sync-q-${Date.now()}`,
    });

    await runMigrations({
      databaseUrl: container.config.DATABASE_URL,
      embeddingDimensions: container.config.EMBEDDING_DIMENSIONS,
    });
    await Promise.all([
      container.ports.storage.ensureReady(),
      container.ports.queue.ensureReady(),
    ]);
  });

  afterAll(async () => {
    const states = await container.ports.search.listSyncStates(namespace);
    for (const st of states) {
      await container.ports.search.deleteNote(namespace, st.path).catch(() => {});
    }
    await container.close();
    await rm(tmpVaultDir, { recursive: true, force: true });
  });

  async function drainQueue(): Promise<number> {
    let processed = 0;
    for (let round = 0; round < 5; round += 1) {
      const msgs = await container.ports.queue.receive(10, 0);
      if (msgs.length === 0) break;
      for (const msg of msgs) {
        await container.useCases.indexNote.execute(msg.body);
        await container.ports.queue.ack(msg.receiptHandle);
        processed += 1;
      }
    }
    return processed;
  }

  it("reconciles offline edits on startup and indexes them into pgvector", async () => {
    await mkdir(path.join(tmpVaultDir, "personal/travel"), { recursive: true });
    await writeFile(
      path.join(tmpVaultDir, "personal/travel/lisbon.md"),
      `---
title: Lisbon Weekend
domain: personal/travel
tags: [portugal, food]
status: active
updated_at: 2026-12-06T12:00:00Z
---

# Lisbon Weekend

## Pastries
Eat Pastéis de Belém warm with cinnamon.
`,
      "utf8",
    );

    const summary = await container.useCases.reconcileVault.execute(namespace);
    expect(summary.enqueuedUpserts).toBe(1);

    const drained = await drainQueue();
    expect(drained).toBe(1);

    const search = await container.useCases.searchNotes.execute({
      namespace,
      query: "Pastéis de Belém Lisbon",
      domain: "personal/travel",
    });
    expect(search.results[0]?.notePath).toBe("personal/travel/lisbon.md");
  });

  it("detects live human edits via Chokidar and suppresses echo loops on MCP write/patch", async () => {
    const events: { kind: string; path: string }[] = [];
    const watcher = new ChokidarVaultWatcher(
      container.ports.vault,
      container.ports.storage,
      container.ports.queue,
      container.ports.search,
      {
        vaultRoot: tmpVaultDir,
        namespace,
        debounceMs: 100,
        onEventProcessed: (ev) => events.push(ev),
        logger: () => {},
      },
    );

    await watcher.start();
    try {
      // 1. Human edit on disk triggers Chokidar -> S3 -> SQS
      await mkdir(path.join(tmpVaultDir, "personal/wishlist"), { recursive: true });
      await writeFile(
        path.join(tmpVaultDir, "personal/wishlist/headphones.md"),
        `# Headphones Wishlist\n\n## Over-Ear\n- Sony WH-1000XM6\n`,
        "utf8",
      );

      for (let i = 0; i < 30; i += 1) {
        if (events.some((e) => e.path === "personal/wishlist/headphones.md" && e.kind === "upsert")) {
          break;
        }
        await sleep(100);
      }

      expect(
        events.some((e) => e.path === "personal/wishlist/headphones.md" && e.kind === "upsert"),
      ).toBe(true);

      expect(await drainQueue()).toBeGreaterThanOrEqual(1);

      // 2. MCP patch_note writes file + snapshots .history/ + enqueues once;
      //    Chokidar receives OS event and MUST suppress the echo via SHA-256 hash.
      events.length = 0;
      const patched = await container.useCases.patchNote.execute({
        namespace,
        path: "personal/wishlist/headphones.md",
        heading: "Over-Ear",
        content: "- Bose QuietComfort Ultra",
        mode: "append",
      });
      expect(patched.snapshotPath).toMatch(/^\.history\/personal\/wishlist\/headphones\.md\//);

      // Wait for chokidar debounce window to fire
      await sleep(500);

      expect(
        events.some((e) => e.path === "personal/wishlist/headphones.md" && e.kind === "upsert"),
      ).toBe(false);
      expect(
        events.some((e) => e.path === "personal/wishlist/headphones.md" && e.kind === "echo-ignored"),
      ).toBe(true);

      // Exactly 1 job from patch_note (not 2)
      expect(await drainQueue()).toBe(1);

      // Snapshot exists in .history/
      const snapshots = await readdir(
        path.join(tmpVaultDir, ".history/personal/wishlist/headphones.md"),
      );
      expect(snapshots.length).toBe(1);

      // Newly appended item is searchable
      const res = await container.useCases.searchNotes.execute({
        namespace,
        query: "Bose QuietComfort Ultra",
      });
      expect(res.results[0]?.notePath).toBe("personal/wishlist/headphones.md");
    } finally {
      await watcher.stop();
    }
  });
});
