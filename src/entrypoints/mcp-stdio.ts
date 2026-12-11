import { startMcpStdioServer } from "../adapters/mcp/stdio.transport.js";
import { createContainer } from "../config/container.js";

async function main(): Promise<void> {
  const container = createContainer();
  await Promise.all([
    container.ports.storage.ensureReady().catch(() => {}),
    container.ports.queue.ensureReady().catch(() => {}),
  ]);

  const shutdown = async () => {
    await container.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await startMcpStdioServer(container);
}

main().catch((err) => {
  console.error("[mcp-stdio] Fatal error:", err);
  process.exit(1);
});
