import { appendWriteAuditLog, summarizeWriteResponse } from "./audit-log.js";
import { ICountConfig, resolveApiToken } from "./config.js";

export const READ_METHODS = new Set([
  "client/info",
  "client/get_list",
  "doc/search",
  "doc/info",
  "doc/get_doc_url",
  "income_type/get_list",
  "bank/accounts",
  "doc/types",
  "paypage/get_list",
  "paypage/info",
] as const);

export const WRITE_METHODS = new Set([
  "client/create",
  "client/update",
  "doc/create",
  "doc/email",
] as const);

export type ReadMethod = typeof READ_METHODS extends Set<infer T> ? T : never;
export type WriteMethod = typeof WRITE_METHODS extends Set<infer T> ? T : never;
export type AllowedMethod = ReadMethod | WriteMethod;

export type FetchLike = typeof fetch;

export interface ICountCallOptions {
  dryRun?: boolean;
}

export class ICountApiError extends Error {
  public readonly statusCode?: number;
  public readonly reason?: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    opts?: {
      statusCode?: number;
      reason?: string;
      details?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = "ICountApiError";
    this.statusCode = opts?.statusCode;
    this.reason = opts?.reason;
    this.details = opts?.details;
  }
}

export class ICountClient {
  private readonly config: ICountConfig;
  private readonly fetchFn: FetchLike;

  constructor(config: ICountConfig, fetchFn: FetchLike = fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }

  public isWriteEnabled(): boolean {
    return this.config.enableWrite;
  }

  public async callRead(
    method: ReadMethod,
    payload: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    if (!READ_METHODS.has(method)) {
      throw new ICountApiError(`Refused: "${String(method)}" is not in the READ allowlist.`);
    }
    return this.request(method, payload);
  }

  public async callWrite(
    method: WriteMethod,
    payload: Record<string, unknown>,
    options: ICountCallOptions = {},
  ): Promise<Record<string, unknown>> {
    if (!WRITE_METHODS.has(method)) {
      throw new ICountApiError(`Refused: "${String(method)}" is not in the WRITE allowlist.`);
    }
    if (!this.config.enableWrite) {
      throw new ICountApiError(
        `Write operations are disabled (ICOUNT_ENABLE_WRITE is not "true"). Refused to execute "${method}".`,
      );
    }

    if (options.dryRun) {
      return {
        dry_run: true,
        method,
        url: `${this.config.baseUrl}${method}`,
        payload,
      };
    }

    try {
      const response = await this.request(method, payload);
      const ok = response.status !== false;
      await appendWriteAuditLog(this.config.writeLogPath, {
        method,
        request: payload,
        ok,
        responseSummary: summarizeWriteResponse(response),
        ...(ok
          ? {}
          : {
              error: String(
                response.error_description ?? response.reason ?? "iCount returned status=false",
              ),
            }),
      });
      return response;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await appendWriteAuditLog(this.config.writeLogPath, {
        method,
        request: payload,
        ok: false,
        error: message,
      });
      throw error;
    }
  }

  private async request(
    method: AllowedMethod,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const token = await resolveApiToken(this.config);
    const url = `${this.config.baseUrl}${method}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const response = await this.fetchFn(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const rawText = await response.text();
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        throw new ICountApiError(
          `iCount API returned non-JSON response (HTTP ${response.status}) for ${method}.`,
          { statusCode: response.status },
        );
      }

      delete parsed.api;

      if (response.status === 401 || response.status === 403) {
        throw new ICountApiError(
          `iCount authentication failed (HTTP ${response.status}). Note that iCount API tokens expire every 30 days and may need rotation.`,
          {
            statusCode: response.status,
            reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
            details: parsed,
          },
        );
      }

      if (!response.ok) {
        throw new ICountApiError(
          `iCount API HTTP ${response.status} on ${method}: ${String(
            parsed.error_description ?? parsed.reason ?? response.statusText,
          )}`,
          {
            statusCode: response.status,
            reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
            details: parsed,
          },
        );
      }

      if (parsed.status === false) {
        const reason = typeof parsed.reason === "string" ? parsed.reason : "unknown_error";
        const description =
          typeof parsed.error_description === "string"
            ? parsed.error_description
            : reason;
        const authHint = /auth|token|sid|login|unauthorized/i.test(`${reason} ${description}`)
          ? " (Note: iCount API tokens expire every 30 days.)"
          : "";
        throw new ICountApiError(`iCount API error on ${method}: ${description}${authHint}`, {
          reason,
          details: parsed,
        });
      }

      return parsed;
    } catch (error) {
      if (error instanceof ICountApiError) {
        throw error;
      }
      if ((error as Error).name === "AbortError") {
        throw new ICountApiError(
          `iCount API request timed out after ${this.config.timeoutMs}ms on ${method}.`,
        );
      }
      throw new ICountApiError(
        `Network error calling iCount ${method}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
