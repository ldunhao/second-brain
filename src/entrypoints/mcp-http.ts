import { startMcpHttpServer } from "../adapters/mcp/http.transport.js";
import { createContainer } from "../config/container.js";

async function main(): Promise<void> {
  const container = createContainer();
  await Promise.all([
    container.ports.storage.ensureReady().catch(() => {}),
    container.ports.queue.ensureReady().catch(() => {}),
  ]);

  const running = await startMcpHttpServer(container);
  console.error(`[mcp-http] Listening at ${running.url}`);

  const shutdown = async (signal: string) => {
    console.error(`[mcp-http] Received ${signal}, shutting down...`);
    await running.close();
    await container.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[mcp-http] Fatal error:", err);
  process.exit(1);
});
