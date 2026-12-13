import { readFile } from "node:fs/promises";

export const DEFAULT_BASE_URL = "https://api.icount.co.il/api/v3.php/";
export const DEFAULT_TIMEOUT_MS = 60_000;

export interface ICountConfig {
  baseUrl: string;
  tokenFile?: string;
  token?: string;
  enableWrite: boolean;
  writeLogPath?: string;
  timeoutMs: number;
}

function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.endsWith("/") ? rawUrl : `${rawUrl}/`;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ICountConfig {
  const tokenFile = env.ICOUNT_API_TOKEN_FILE?.trim() || undefined;
  const token = env.ICOUNT_API_TOKEN?.trim() || undefined;
  const writeLogPath = env.ICOUNT_WRITE_LOG_PATH?.trim() || undefined;
  const enableWrite = env.ICOUNT_ENABLE_WRITE?.trim().toLowerCase() === "true";
  const baseUrl = normalizeBaseUrl(
    env.ICOUNT_API_BASE_URL?.trim() || DEFAULT_BASE_URL,
  );
  const timeoutMs = parsePositiveInt(env.ICOUNT_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);

  return {
    baseUrl,
    tokenFile,
    token,
    enableWrite,
    writeLogPath,
    timeoutMs,
  };
}

/**
 * Resolves the active iCount API Bearer token.
 * When `tokenFile` is configured, it is read dynamically on every call so
 * 30-day token rotations take effect immediately without restarting the server.
 */
export async function resolveApiToken(config: ICountConfig): Promise<string> {
  if (config.tokenFile) {
    let raw: string;
    try {
      raw = await readFile(config.tokenFile, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "UNKNOWN";
      throw new Error(
        `Failed to read ICOUNT_API_TOKEN_FILE (error: ${code}). Verify the file exists and is readable.`,
      );
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new Error(
        "ICOUNT_API_TOKEN_FILE is empty. Place a valid iCount API v3 token inside the file.",
      );
    }
    return trimmed;
  }

  if (config.token) {
    return config.token;
  }

  throw new Error(
    "Missing iCount API credentials. Set ICOUNT_API_TOKEN_FILE (recommended) or ICOUNT_API_TOKEN.",
  );
}
