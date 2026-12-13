#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfigFromEnv } from "./config.js";
import { ICountClient } from "./icount-client.js";
import { createICountMcpServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfigFromEnv(process.env);
  const client = new ICountClient(config);
  const server = createICountMcpServer(client);
  const transport = new StdioServerTransport();

  await server.connect(transport);
}

main().catch((error) => {
  console.error(
    "Fatal error starting icount-mcp:",
    error instanceof Error ? error.message : String(error),
  );
  process.exit(1);
});
