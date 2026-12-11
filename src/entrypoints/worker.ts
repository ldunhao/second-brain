import { mkdir } from "node:fs/promises";
import path from "node:path";
import { ChokidarVaultWatcher } from "../adapters/watcher/chokidar.watcher.js";
import { createContainer } from "../config/container.js";
import { runMigrations } from "../config/migrate.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const container = createContainer();
  const { config, ports, useCases } = container;

  await mkdir(path.resolve(config.VAULT_PATH), { recursive: true });

  console.error("[worker] Running database migrations...");
  await runMigrations({
    databaseUrl: config.DATABASE_URL,
    embeddingDimensions: config.EMBEDDING_DIMENSIONS,
  });

  console.error("[worker] Bootstrapping storage & queue...");
  await Promise.all([ports.storage.ensureReady(), ports.queue.ensureReady()]);

  console.error(`[worker] Reconciling vault "${config.VAULT_PATH}"...`);
  const summary = await useCases.reconcileVault.execute(config.DEFAULT_NAMESPACE, {
    ensureStorageMirrored: Boolean(config.AWS_ENDPOINT_URL),
  });
  console.error(
    `[worker] Reconciliation complete: scanned=${summary.scanned}, upserts=${summary.enqueuedUpserts}, deletes=${summary.enqueuedDeletes}, mirrored=${summary.syncedToStorageOnly}, unchanged=${summary.unchanged}`,
  );

  const watcher = new ChokidarVaultWatcher(
    ports.vault,
    ports.storage,
    ports.queue,
    ports.search,
    {
      vaultRoot: config.VAULT_PATH,
      namespace: config.DEFAULT_NAMESPACE,
    },
  );
  await watcher.start();

  let running = true;
  const shutdown = async (signal: string) => {
    if (!running) return;
    running = false;
    console.error(`[worker] Received ${signal}, shutting down...`);
    await watcher.stop();
    await container.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  console.error("[worker] Listening for SQS indexing jobs...");
  while (running) {
    try {
      const messages = await ports.queue.receive(5, 2);
      if (messages.length === 0) {
        await sleep(300);
        continue;
      }

      for (const msg of messages) {
        try {
          const result = await useCases.indexNote.execute(msg.body);
          await ports.queue.ack(msg.receiptHandle);
          console.error(
            `[worker] Job ${msg.body.type} ${msg.body.path} -> ${result.action}${result.chunkCount !== undefined ? ` (${result.chunkCount} chunks)` : ""}`,
          );
        } catch (err) {
          console.error(`[worker] Failed processing job for ${msg.body.path}:`, err);
        }
      }
    } catch (err) {
      if (running) {
        console.error("[worker] Queue polling error:", err);
        await sleep(2000);
      }
    }
  }
}

main().catch((err) => {
  console.error("[worker] Fatal error:", err);
  process.exit(1);
});
