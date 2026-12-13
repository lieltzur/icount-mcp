import { readFile } from "node:fs/promises";
import {
  DEFAULT_KEYCHAIN_TARGET,
  deleteKeychainSecret,
  readKeychainSecret,
  writeKeychainSecret,
} from "./keychain.js";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

async function readStdinAll(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function promptSecretInteractive(promptText: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return readStdinAll();
  }

  return new Promise((resolve, reject) => {
    process.stderr.write(promptText);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();

    let value = "";
    const onData = (buf: Buffer) => {
      const str = buf.toString("utf8");
      for (const ch of str) {
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stderr.write("\n");
          resolve(value.trim());
          return;
        }
        if (ch === "\u0003") {
          cleanup();
          process.stderr.write("\n");
          reject(new Error("Cancelled by user."));
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
        } else {
          value += ch;
        }
      }
    };

    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };

    stdin.on("data", onData);
  });
}

function printTokenHelp(): void {
  const lines = [
    "Manage your iCount API token in the OS Keychain (Windows Credential Manager / macOS Keychain / Linux Secret Service).",
    "",
    "Usage:",
    "  icount-mcp token set [--target <name>] [--from-file <path> | --stdin]",
    "  icount-mcp token status [--target <name>]",
    "  icount-mcp token delete [--target <name>]",
    "",
    `Default target: ${DEFAULT_KEYCHAIN_TARGET} (or ICOUNT_KEYCHAIN_TARGET env var)`,
  ];
  console.log(lines.join("\n"));
}

export async function runTokenCli(argv: string[]): Promise<void> {
  const subcommand = argv[0];
  const rest = argv.slice(1);
  const target =
    parseFlag(rest, "--target") ??
    process.env.ICOUNT_KEYCHAIN_TARGET?.trim() ??
    DEFAULT_KEYCHAIN_TARGET;

  if (!subcommand || subcommand === "--help" || subcommand === "-h") {
    printTokenHelp();
    return;
  }

  if (subcommand === "status") {
    const existing = await readKeychainSecret(target);
    console.log(
      existing
        ? `Keychain target "${target}": SET (token value is hidden)`
        : `Keychain target "${target}": NOT_SET`,
    );
    return;
  }

  if (subcommand === "delete") {
    const deleted = await deleteKeychainSecret(target);
    console.log(
      deleted
        ? `Deleted token for target "${target}" from OS keychain.`
        : `No token was stored for target "${target}".`,
    );
    return;
  }

  if (subcommand === "set") {
    const fromFile = parseFlag(rest, "--from-file");
    const useStdin = rest.includes("--stdin");

    let secret: string;
    if (fromFile) {
      secret = (await readFile(fromFile, "utf8")).trim();
    } else if (useStdin) {
      secret = await readStdinAll();
    } else {
      secret = await promptSecretInteractive(
        `Enter iCount API v3 token for "${target}" (input hidden): `,
      );
    }

    if (!secret) {
      throw new Error("Token is empty; nothing was stored.");
    }

    await writeKeychainSecret(target, secret);
    secret = "";
    console.log(
      `Stored iCount API token securely in OS keychain under target "${target}".`,
    );
    return;
  }

  throw new Error(`Unknown token subcommand "${subcommand}". Run "icount-mcp token --help".`);
}
