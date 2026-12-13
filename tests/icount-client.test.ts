import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_BASE_URL, type ICountConfig } from "../src/config.js";
import { ICountApiError, ICountClient } from "../src/icount-client.js";

function makeResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("ICountClient", () => {
  it("blocks write methods when enableWrite is false", async () => {
    const config: ICountConfig = {
      baseUrl: DEFAULT_BASE_URL,
      token: "synthetic-token",
      enableWrite: false,
      timeoutMs: 5000,
    };
    const client = new ICountClient(config, async () => {
      throw new Error("fetch should not be called");
    });

    await assert.rejects(
      () => client.callWrite("doc/create", { doctype: "receipt" }),
      (err: unknown) =>
        err instanceof ICountApiError && /Write operations are disabled/i.test(err.message),
    );
  });

  it("returns payload without HTTP call in dryRun mode", async () => {
    let called = false;
    const config: ICountConfig = {
      baseUrl: DEFAULT_BASE_URL,
      token: "synthetic-token",
      enableWrite: true,
      timeoutMs: 5000,
    };
    const client = new ICountClient(config, async () => {
      called = true;
      return makeResponse({ status: true });
    });

    const result = await client.callWrite(
      "doc/create",
      { doctype: "trec", sanity_string: "test-key-01" },
      { dryRun: true },
    );

    assert.equal(called, false);
    assert.equal(result.dry_run, true);
    assert.equal(result.method, "doc/create");
  });

  it("reads token dynamically from tokenFile on every request and strips api metadata", async () => {
    const dir = await mkdtemp(join(tmpdir(), "icount-mcp-test-"));
    const tokenFile = join(dir, "token.txt");
    const seenHeaders: string[] = [];

    try {
      await writeFile(tokenFile, "first-synthetic-token\n", "utf8");
      const config: ICountConfig = {
        baseUrl: DEFAULT_BASE_URL,
        tokenFile,
        enableWrite: false,
        timeoutMs: 5000,
      };
      const client = new ICountClient(config, async (_url, init) => {
        const headers = init?.headers as Record<string, string>;
        seenHeaders.push(headers.Authorization ?? "");
        return makeResponse({
          status: true,
          api: { version: "3.0", verbose: true },
          types: ["trec", "receipt"],
        });
      });

      const r1 = await client.callRead("doc/types");
      assert.equal("api" in r1, false);
      assert.deepEqual(r1.types, ["trec", "receipt"]);

      await writeFile(tokenFile, "rotated-synthetic-token", "utf8");
      await client.callRead("doc/types");

      assert.deepEqual(seenHeaders, [
        "Bearer first-synthetic-token",
        "Bearer rotated-synthetic-token",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("writes JSONL audit log on executed writes without leaking tokens", async () => {
    const dir = await mkdtemp(join(tmpdir(), "icount-mcp-audit-"));
    const logPath = join(dir, "write_log.jsonl");

    try {
      const config: ICountConfig = {
        baseUrl: DEFAULT_BASE_URL,
        token: "secret-synthetic-token-never-log",
        enableWrite: true,
        writeLogPath: logPath,
        timeoutMs: 5000,
      };
      const client = new ICountClient(config, async () =>
        makeResponse({ status: true, doctype: "trec", docnum: 4201 }),
      );

      await client.callWrite("doc/create", {
        doctype: "trec",
        client_id: 99,
        sanity_string: "audit-test-001",
      });

      const logContent = await readFile(logPath, "utf8");
      assert.equal(logContent.includes("secret-synthetic-token-never-log"), false);
      const parsed = JSON.parse(logContent.trim()) as Record<string, unknown>;
      assert.equal(parsed.method, "doc/create");
      assert.equal(parsed.ok, true);
      assert.deepEqual(parsed.responseSummary, {
        status: true,
        doctype: "trec",
        docnum: 4201,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("adds 30-day token rotation hint on HTTP 401", async () => {
    const config: ICountConfig = {
      baseUrl: DEFAULT_BASE_URL,
      token: "expired-token",
      enableWrite: false,
      timeoutMs: 5000,
    };
    const client = new ICountClient(config, async () =>
      makeResponse({ status: false, reason: "invalid_token" }, 401),
    );

    await assert.rejects(
      () => client.callRead("bank/accounts"),
      (err: unknown) => err instanceof ICountApiError && /30 days/i.test(err.message),
    );
  });
});
