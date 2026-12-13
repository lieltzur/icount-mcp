import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_BASE_URL, type ICountConfig, resolveApiToken } from "../src/config.js";
import { ICountClient } from "../src/icount-client.js";
import {
  type CommandRunner,
  deleteKeychainSecret,
  readKeychainSecret,
  writeKeychainSecret,
} from "../src/keychain.js";

describe("OS Keychain adapter (Windows / macOS / Linux)", () => {
  it("passes Windows Credential Manager target and secret via env, never argv", async () => {
    const calls: Array<{
      cmd: string;
      args: string[];
      env?: NodeJS.ProcessEnv;
      stdin?: string;
    }> = [];

    const mockRunner: CommandRunner = async (cmd, args, opts) => {
      calls.push({ cmd, args, env: opts.env, stdin: opts.stdin });
      const encodedIdx = args.indexOf("-EncodedCommand");
      const decoded =
        encodedIdx !== -1 && args[encodedIdx + 1]
          ? Buffer.from(args[encodedIdx + 1]!, "base64").toString("utf16le")
          : (opts.stdin ?? "");
      if (decoded.includes("[WinCredHelper]::Write(")) {
        return { code: 0, stdout: "", stderr: "" };
      }
      if (decoded.includes("[WinCredHelper]::Read(")) {
        return { code: 0, stdout: "synthetic-win-secret", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };

    await writeKeychainSecret("icount-test-target", "synthetic-win-secret", {
      platform: "win32",
      runner: mockRunner,
    });
    const readVal = await readKeychainSecret("icount-test-target", {
      platform: "win32",
      runner: mockRunner,
    });
    const deleted = await deleteKeychainSecret("icount-test-target", {
      platform: "win32",
      runner: mockRunner,
    });

    assert.equal(readVal, "synthetic-win-secret");
    assert.equal(deleted, true);
    assert.equal(calls.length, 3);
    for (const c of calls) {
      assert.equal(c.cmd, "powershell.exe");
      assert.equal(c.args.join(" ").includes("synthetic-win-secret"), false);
      assert.equal(c.env?.ICOUNT_CRED_TARGET, "icount-test-target");
    }
    assert.equal(calls[0]?.env?.ICOUNT_CRED_SECRET, "synthetic-win-secret");
  });

  it("returns null when credential is missing (exit code 3 on Windows)", async () => {
    const mockRunner: CommandRunner = async () => ({
      code: 3,
      stdout: "",
      stderr: "",
    });
    const result = await readKeychainSecret("missing-target", {
      platform: "win32",
      runner: mockRunner,
    });
    assert.equal(result, null);
  });

  it("prioritizes keychainTarget over tokenFile and token", async () => {
    const mockRunner: CommandRunner = async () => ({
      code: 0,
      stdout: "from-keychain",
      stderr: "",
    });
    const config: ICountConfig = {
      baseUrl: DEFAULT_BASE_URL,
      keychainTarget: "icount-mcp",
      token: "from-env",
      enableWrite: false,
      timeoutMs: 5000,
    };

    const token = await resolveApiToken(config, {
      platform: "win32",
      runner: mockRunner,
    });
    assert.equal(token, "from-keychain");
  });

  it("caches keychain lookups and automatically refreshes once on HTTP 401", async () => {
    let keychainReads = 0;
    let activeSecret = "old-expired-token";

    const mockRunner: CommandRunner = async () => {
      keychainReads += 1;
      return { code: 0, stdout: activeSecret, stderr: "" };
    };

    const seenAuthHeaders: string[] = [];
    const client = new ICountClient(
      {
        baseUrl: DEFAULT_BASE_URL,
        keychainTarget: "icount-mcp",
        enableWrite: false,
        timeoutMs: 5000,
      },
      {
        keychainOpts: { platform: "win32", runner: mockRunner },
        keychainCacheTtlMs: 60_000,
        fetchFn: async (_url, init) => {
          const auth = (init?.headers as Record<string, string>).Authorization ?? "";
          seenAuthHeaders.push(auth);
          if (auth === "Bearer old-expired-token" && seenAuthHeaders.length >= 2) {
            return new Response(
              JSON.stringify({ status: false, reason: "invalid_token" }),
              { status: 401, headers: { "Content-Type": "application/json" } },
            );
          }
          return new Response(JSON.stringify({ status: true, accounts: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
      },
    );

    // 1st call populates cache
    await client.callRead("bank/accounts");
    assert.equal(keychainReads, 1);

    // Rotate secret in keychain; 2nd call hits cache -> 401 -> refreshes keychain -> succeeds!
    activeSecret = "fresh-rotated-token";
    const res = await client.callRead("bank/accounts");
    assert.equal(res.status, true);
    assert.equal(keychainReads, 2);
    assert.deepEqual(seenAuthHeaders, [
      "Bearer old-expired-token",
      "Bearer old-expired-token",
      "Bearer fresh-rotated-token",
    ]);
  });
});
