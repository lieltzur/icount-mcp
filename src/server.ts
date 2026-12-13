import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ICountClient } from "./icount-client.js";
import { registerReadTools } from "./tools/read-tools.js";
import { registerWriteTools } from "./tools/write-tools.js";

export const SERVER_NAME = "icount-mcp";
export const SERVER_VERSION = "0.1.0";

export function createICountMcpServer(client: ICountClient): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerReadTools(server, client);

  if (client.isWriteEnabled()) {
    registerWriteTools(server, client);
  }

  return server;
}
