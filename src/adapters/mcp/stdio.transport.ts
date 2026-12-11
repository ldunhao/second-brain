import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { AppContainer } from "../../config/container.js";
import { createSecondBrainMcpServer } from "./server.js";

export async function startMcpStdioServer(container: AppContainer): Promise<void> {
  const server = createSecondBrainMcpServer(container);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[mcp-stdio] SecondBrain MCP server connected over stdio.");
}
