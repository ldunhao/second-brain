import { createContainer } from "../config/container.js";
import { runMigrations } from "../config/migrate.js";

async function main(): Promise<void> {
  const command = process.argv[2];
  const container = createContainer();
  const { config, ports, useCases } = container;

  try {
    switch (command) {
      case "bootstrap-aws": {
        await Promise.all([ports.storage.ensureReady(), ports.queue.ensureReady()]);
        console.log(
          `Bootstrapped S3 bucket "${config.S3_BUCKET}" and SQS queue "${config.SQS_QUEUE_NAME}".`,
        );
        break;
      }

      case "reconcile": {
        await runMigrations({
          databaseUrl: config.DATABASE_URL,
          embeddingDimensions: config.EMBEDDING_DIMENSIONS,
        });
        await Promise.all([ports.storage.ensureReady(), ports.queue.ensureReady()]);
        const summary = await useCases.reconcileVault.execute(config.DEFAULT_NAMESPACE, {
          ensureStorageMirrored: Boolean(config.AWS_ENDPOINT_URL),
        });
        console.log(JSON.stringify(summary, null, 2));
        break;
      }

      case "reindex": {
        await runMigrations({
          databaseUrl: config.DATABASE_URL,
          embeddingDimensions: config.EMBEDDING_DIMENSIONS,
        });
        await Promise.all([ports.storage.ensureReady(), ports.queue.ensureReady()]);
        const files = await ports.vault.listFiles();
        let indexed = 0;
        let totalChunks = 0;

        for (const fileMeta of files) {
          const disk = await ports.vault.read(fileMeta.path);
          if (!disk) continue;
          await ports.storage.putObject(
            `${config.DEFAULT_NAMESPACE}/${disk.path}`,
            disk.content,
            disk.contentHash,
          );
          const result = await useCases.indexNote.execute(
            {
              type: "upsert",
              namespace: config.DEFAULT_NAMESPACE,
              path: disk.path,
              contentHash: disk.contentHash,
              enqueuedAt: new Date().toISOString(),
            },
            { force: true },
          );
          if (result.action === "indexed") {
            indexed += 1;
            totalChunks += result.chunkCount ?? 0;
          }
        }
        console.log(`Reindexed ${indexed} notes (${totalChunks} chunks) in namespace "${config.DEFAULT_NAMESPACE}".`);
        break;
      }

      default: {
        console.error(
          "Usage: npm run cli -- <bootstrap-aws | reconcile | reindex>",
        );
        process.exitCode = 1;
      }
    }
  } finally {
    await container.close();
  }
}

main().catch((err) => {
  console.error("[cli] Error:", err);
  process.exit(1);
});
