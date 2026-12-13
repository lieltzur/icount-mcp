import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DEFAULT_BASE_URL, type ICountConfig } from "../src/config.js";
import { type FetchLike, ICountClient } from "../src/icount-client.js";
import { createICountMcpServer } from "../src/server.js";

async function connectTestPair(config: ICountConfig, fetchFn: FetchLike) {
  const icount = new ICountClient(config, fetchFn);
  const server = createICountMcpServer(icount);
  const client = new Client({ name: "test-client", version: "0.0.1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function jsonResponse(body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("icount-mcp server tool registration & behavior", () => {
  it("registers only 10 read-only tools when ICOUNT_ENABLE_WRITE is false", async () => {
    const { client, close } = await connectTestPair(
      {
        baseUrl: DEFAULT_BASE_URL,
        token: "synthetic-token",
        enableWrite: false,
        timeoutMs: 5000,
      },
      async () => jsonResponse({ status: true }),
    );

    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      assert.equal(names.length, 10);
      assert.equal(names.includes("icount_doc_create"), false);
      assert.equal(names.includes("icount_client_create"), false);
      assert.equal(names.includes("icount_doc_search"), true);
    } finally {
      await close();
    }
  });

  it("registers all 14 tools when ICOUNT_ENABLE_WRITE is true", async () => {
    const { client, close } = await connectTestPair(
      {
        baseUrl: DEFAULT_BASE_URL,
        token: "synthetic-token",
        enableWrite: true,
        timeoutMs: 5000,
      },
      async () => jsonResponse({ status: true }),
    );

    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name);
      assert.equal(names.length, 14);
      assert.equal(names.includes("icount_client_create"), true);
      assert.equal(names.includes("icount_client_update"), true);
      assert.equal(names.includes("icount_doc_create"), true);
      assert.equal(names.includes("icount_doc_email"), true);
    } finally {
      await close();
    }
  });

  it("splits icount_doc_search into narrow windows and filters by bank_account_id", async () => {
    const requestedBodies: Array<Record<string, unknown>> = [];

    const { client, close } = await connectTestPair(
      {
        baseUrl: DEFAULT_BASE_URL,
        token: "synthetic-token",
        enableWrite: false,
        timeoutMs: 5000,
      },
      async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        requestedBodies.push(body);
        if (body.start_date === "2026-05-01") {
          return jsonResponse({
            status: true,
            results_list: [
              { doctype: "trec", docnum: 10, banktransfer: { account: 4, sum: 100 } },
              { doctype: "trec", docnum: 11, banktransfer: { account: 7, sum: 200 } },
            ],
          });
        }
        return jsonResponse({
          status: true,
          results_list: [
            { doctype: "trec", docnum: 12, banktransfer: { account: 4, sum: 300 } },
          ],
        });
      },
    );

    try {
      const res = await client.callTool({
        name: "icount_doc_search",
        arguments: {
          start_date: "2026-05-01",
          end_date: "2026-05-07",
          window_days: 4,
          detail_level: 10,
          bank_account_id: 4,
        },
      });

      assert.equal(requestedBodies.length, 2);
      assert.equal(requestedBodies[0]?.start_date, "2026-05-01");
      assert.equal(requestedBodies[0]?.end_date, "2026-05-04");
      assert.equal(requestedBodies[1]?.start_date, "2026-05-05");
      assert.equal(requestedBodies[1]?.end_date, "2026-05-07");

      const firstBlock = (res.content as Array<{ type: string; text: string }>)[0];
      const payload = JSON.parse(firstBlock!.text) as {
        windows_queried: number;
        total_found: number;
        results: Array<{ docnum: number }>;
      };
      assert.equal(payload.windows_queried, 2);
      assert.equal(payload.total_found, 2);
      assert.deepEqual(
        payload.results.map((r) => r.docnum),
        [10, 12],
      );
    } finally {
      await close();
    }
  });

  it("rejects invalid Israeli ID on icount_client_create and supports dry_run", async () => {
    const { client, close } = await connectTestPair(
      {
        baseUrl: DEFAULT_BASE_URL,
        token: "synthetic-token",
        enableWrite: true,
        timeoutMs: 5000,
      },
      async () => {
        throw new Error("fetch should not be called on validation failure or dry_run");
      },
    );

    try {
      const badRes = await client.callTool({
        name: "icount_client_create",
        arguments: {
          client_name: "Test Donor",
          vat_id: "123456789",
          dry_run: true,
        },
      });
      assert.equal(badRes.isError, true);

      const goodRes = await client.callTool({
        name: "icount_client_create",
        arguments: {
          client_name: "Test Donor",
          vat_id: "12345674",
          dry_run: true,
        },
      });
      assert.notEqual(goodRes.isError, true);
      const firstBlock = (goodRes.content as Array<{ type: string; text: string }>)[0];
      const parsed = JSON.parse(firstBlock!.text) as {
        dry_run: boolean;
        payload: { vat_id: string };
      };
      assert.equal(parsed.dry_run, true);
      assert.equal(parsed.payload.vat_id, "012345674");
    } finally {
      await close();
    }
  });
});
