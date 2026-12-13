import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export interface WriteAuditEntry {
  timestamp: string;
  method: string;
  request: Record<string, unknown>;
  ok: boolean;
  responseSummary?: Record<string, unknown>;
  error?: string;
}

const REDACTED_KEYS = new Set([
  "access_token",
  "token",
  "sid",
  "pass",
  "password",
  "authorization",
]);

function sanitizeForLog(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sanitizeForLog);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(key.toLowerCase())) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = sanitizeForLog(val);
      }
    }
    return out;
  }
  return value;
}

export function summarizeWriteResponse(
  response: Record<string, unknown>,
): Record<string, unknown> {
  const keysToKeep = [
    "status",
    "reason",
    "error_description",
    "client_id",
    "doctype",
    "docnum",
    "doc_url",
    "doc_copy_url",
    "sent",
  ];
  const summary: Record<string, unknown> = {};
  for (const key of keysToKeep) {
    if (response[key] !== undefined) {
      summary[key] = response[key];
    }
  }
  return summary;
}

export async function appendWriteAuditLog(
  logPath: string | undefined,
  entry: Omit<WriteAuditEntry, "timestamp">,
): Promise<void> {
  if (!logPath) return;

  const fullEntry: WriteAuditEntry = {
    timestamp: new Date().toISOString(),
    method: entry.method,
    request: sanitizeForLog(entry.request) as Record<string, unknown>,
    ok: entry.ok,
    ...(entry.responseSummary
      ? { responseSummary: sanitizeForLog(entry.responseSummary) as Record<string, unknown> }
      : {}),
    ...(entry.error ? { error: entry.error } : {}),
  };

  await mkdir(dirname(logPath), { recursive: true });
  await appendFile(logPath, `${JSON.stringify(fullEntry)}\n`, "utf8");
}
