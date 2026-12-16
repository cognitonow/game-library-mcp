#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createGameLibraryServer } from "./server.js";

async function main(): Promise<void> {
  const { server, jobs } = createGameLibraryServer();
  const transport = new StdioServerTransport();

  const shutdown = async (): Promise<void> => {
    jobs.shutdownAll();
    try {
      await server.close();
    } catch {
      // ignore
    }
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });

  await server.connect(transport);
  // Log startup to stderr only (stdout is reserved for MCP JSON-RPC traffic)
  console.error("game-library-mcp server listening on stdio");
}

main().catch((err) => {
  console.error("Fatal error starting game-library-mcp:", err);
  process.exit(1);
});
