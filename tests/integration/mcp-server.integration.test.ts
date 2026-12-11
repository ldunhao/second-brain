import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMcpHttpServer } from "../../src/adapters/mcp/http.transport.js";
import { createSecondBrainMcpServer } from "../../src/adapters/mcp/server.js";
import { createContainer, type AppContainer } from "../../src/config/container.js";
import { runMigrations } from "../../src/config/migrate.js";

function parseToolJson<T>(result: unknown): T {
  const items =
    ((result as { content?: { type: string; text?: string }[] })?.content) ?? [];
  const text = items.find((c) => c.type === "text")?.text ?? "{}";
  return JSON.parse(text) as T;
}

describe("MCP Server E2E (All 7 Tools over InMemory & Streamable HTTP)", () => {
  const namespace = `test-mcp-${Date.now()}`;
  let tmpVaultDir: string;
  let container: AppContainer;

  beforeAll(async () => {
    tmpVaultDir = await mkdtemp(path.join(os.tmpdir(), "sb-mcp-test-"));
    container = createContainer({
      VAULT_PATH: tmpVaultDir,
      DEFAULT_NAMESPACE: namespace,
      EMBEDDING_ADAPTER: "fake",
      AWS_ENDPOINT_URL: process.env.AWS_ENDPOINT_URL ?? "https://127.0.0.1:9297",
      AWS_CA_BUNDLE: process.env.AWS_CA_BUNDLE ?? "./.aws-emulator/9297/ca.pem",
      AWS_SHARED_CREDENTIALS_FILE:
        process.env.AWS_SHARED_CREDENTIALS_FILE ?? "./.aws-emulator/9297/emulator_credentials",
      S3_BUCKET: `sb-mcp-${Date.now()}`,
      SQS_QUEUE_NAME: `sb-mcp-q-${Date.now()}`,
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

  async function drainIndexQueue(): Promise<void> {
    for (let i = 0; i < 5; i += 1) {
      const msgs = await container.ports.queue.receive(10, 0);
      if (msgs.length === 0) break;
      for (const msg of msgs) {
        await container.useCases.indexNote.execute(msg.body);
        await container.ports.queue.ack(msg.receiptHandle);
      }
    }
  }

  it("exercises all 7 MCP tools cleanly over InMemoryTransport", async () => {
    const server = createSecondBrainMcpServer(container);
    const client = new Client({ name: "test-client", version: "0.1.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const toolsList = await client.listTools();
      const toolNames = toolsList.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "archive_note",
        "explain_search",
        "list_notes",
        "patch_note",
        "read_note",
        "search_notes",
        "write_note",
      ]);

      // 1. write_note
      const writeRes = await client.callTool({
        name: "write_note",
        arguments: {
          path: "personal/travel/kyoto.md",
          content: "# Kyoto Guide\n\n## Food\n- Nishiki Market\n",
          frontmatter: {
            title: "Kyoto Guide",
            tags: ["japan", "food"],
          },
        },
      });
      expect(writeRes.isError).not.toBe(true);
      const written = parseToolJson<{ path: string; contentHash: string }>(writeRes);
      expect(written.path).toBe("personal/travel/kyoto.md");

      await drainIndexQueue();

      // 2. patch_note
      const patchRes = await client.callTool({
        name: "patch_note",
        arguments: {
          path: "personal/travel/kyoto.md",
          heading: "Food",
          content: "- Menbaka Fire Ramen",
          mode: "append",
        },
      });
      expect(patchRes.isError).not.toBe(true);
      const patched = parseToolJson<{ snapshotPath?: string }>(patchRes);
      expect(patched.snapshotPath).toMatch(/^\.history\//);

      await drainIndexQueue();

      // 3. read_note
      const readRes = await client.callTool({
        name: "read_note",
        arguments: { path: "personal/travel/kyoto.md" },
      });
      const readData = parseToolJson<{ body: string; metadata: { title: string } }>(readRes);
      expect(readData.metadata.title).toBe("Kyoto Guide");
      expect(readData.body).toContain("Menbaka Fire Ramen");

      // 4. list_notes
      const listRes = await client.callTool({
        name: "list_notes",
        arguments: { domain: "personal/travel" },
      });
      const listed = parseToolJson<{ count: number; notes: { path: string }[] }>(listRes);
      expect(listed.count).toBe(1);
      expect(listed.notes[0]?.path).toBe("personal/travel/kyoto.md");

      // 5. search_notes
      const searchRes = await client.callTool({
        name: "search_notes",
        arguments: { query: "Menbaka Fire Ramen Kyoto", domain: "personal/travel" },
      });
      const searched = parseToolJson<{ count: number; results: { path: string }[] }>(searchRes);
      expect(searched.count).toBeGreaterThan(0);
      expect(searched.results[0]?.path).toBe("personal/travel/kyoto.md");

      // 6. explain_search
      const explainRes = await client.callTool({
        name: "explain_search",
        arguments: { query: "Menbaka Fire Ramen" },
      });
      const explained = parseToolJson<{
        timings: { embedMs: number; dbMs: number; totalMs: number };
        results: { rrfScore: number; vectorRank: number | null; ftsRank: number | null }[];
      }>(explainRes);
      expect(explained.timings.totalMs).toBeGreaterThanOrEqual(0);
      expect(explained.results[0]?.rrfScore).toBeGreaterThan(0);
      expect(explained.results[0]?.vectorRank).not.toBeNull();
      expect(explained.results[0]?.ftsRank).not.toBeNull();

      // 7. archive_note
      const archiveRes = await client.callTool({
        name: "archive_note",
        arguments: { path: "personal/travel/kyoto.md" },
      });
      const archived = parseToolJson<{ archivedPath: string }>(archiveRes);
      expect(archived.archivedPath).toBe("archive/personal/travel/kyoto.md");

      const listAfterArchive = await client.callTool({
        name: "list_notes",
        arguments: { domain: "personal/travel" },
      });
      expect(parseToolJson<{ count: number }>(listAfterArchive).count).toBe(0);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("serves MCP tools over stateless Streamable HTTP and responds on /health", async () => {
    const running = await startMcpHttpServer(container, { host: "127.0.0.1", port: 0 });
    try {
      const healthUrl = running.url.replace(/\/mcp$/, "/health");
      const health = await fetch(healthUrl);
      expect(health.status).toBe(200);

      const client = new Client({ name: "http-test-client", version: "0.1.0" });
      const transport = new StreamableHTTPClientTransport(new URL(running.url));
      await client.connect(transport);
      try {
        const tools = await client.listTools();
        expect(tools.tools.length).toBe(7);

        const listRes = await client.callTool({
          name: "list_notes",
          arguments: {},
        });
        expect(listRes.isError).not.toBe(true);
      } finally {
        await client.close();
      }
    } finally {
      await running.close();
    }
  });
});
