import { appendWriteAuditLog, summarizeWriteResponse } from "./audit-log.js";
import { ICountConfig, resolveApiToken } from "./config.js";
import type { KeychainOptions } from "./keychain.js";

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

export interface ICountClientOptions {
  fetchFn?: FetchLike;
  keychainOpts?: KeychainOptions;
  keychainCacheTtlMs?: number;
}

const DEFAULT_KEYCHAIN_CACHE_TTL_MS = 60_000;

export class ICountApiError extends Error {
  public readonly statusCode?: number;
  public readonly reason?: string;
  public readonly details?: Record<string, unknown>;
  public readonly isAuthError: boolean;

  constructor(
    message: string,
    opts?: {
      statusCode?: number;
      reason?: string;
      details?: Record<string, unknown>;
      isAuthError?: boolean;
    },
  ) {
    super(message);
    this.name = "ICountApiError";
    this.statusCode = opts?.statusCode;
    this.reason = opts?.reason;
    this.details = opts?.details;
    this.isAuthError = opts?.isAuthError ?? false;
  }
}

export class ICountClient {
  private readonly config: ICountConfig;
  private readonly fetchFn: FetchLike;
  private readonly keychainOpts?: KeychainOptions;
  private readonly keychainCacheTtlMs: number;
  private cachedKeychainToken?: { value: string; expiresAt: number };

  constructor(
    config: ICountConfig,
    fetchOrOpts: FetchLike | ICountClientOptions = fetch,
  ) {
    this.config = config;
    if (typeof fetchOrOpts === "function") {
      this.fetchFn = fetchOrOpts;
      this.keychainCacheTtlMs = DEFAULT_KEYCHAIN_CACHE_TTL_MS;
    } else {
      this.fetchFn = fetchOrOpts.fetchFn ?? fetch;
      this.keychainOpts = fetchOrOpts.keychainOpts;
      this.keychainCacheTtlMs =
        fetchOrOpts.keychainCacheTtlMs ?? DEFAULT_KEYCHAIN_CACHE_TTL_MS;
    }
  }

  public isWriteEnabled(): boolean {
    return this.config.enableWrite;
  }

  public clearTokenCache(): void {
    this.cachedKeychainToken = undefined;
  }

  public async callRead(
    method: ReadMethod,
    payload: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    if (!READ_METHODS.has(method)) {
      throw new ICountApiError(`Refused: "${String(method)}" is not in the READ allowlist.`);
    }
    return this.requestWithAuthRefresh(method, payload);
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
      const response = await this.requestWithAuthRefresh(method, payload);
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

  private async getToken(forceRefresh = false): Promise<string> {
    if (this.config.keychainTarget) {
      const now = Date.now();
      if (
        !forceRefresh &&
        this.cachedKeychainToken &&
        this.cachedKeychainToken.expiresAt > now
      ) {
        return this.cachedKeychainToken.value;
      }
      const fresh = await resolveApiToken(this.config, this.keychainOpts);
      this.cachedKeychainToken = {
        value: fresh,
        expiresAt: now + this.keychainCacheTtlMs,
      };
      return fresh;
    }
    return resolveApiToken(this.config, this.keychainOpts);
  }

  private async requestWithAuthRefresh(
    method: AllowedMethod,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const usedCache =
      Boolean(this.config.keychainTarget) &&
      Boolean(this.cachedKeychainToken) &&
      this.cachedKeychainToken!.expiresAt > Date.now();

    try {
      const token = await this.getToken(false);
      return await this.request(method, payload, token);
    } catch (error) {
      if (error instanceof ICountApiError && error.isAuthError && usedCache) {
        this.clearTokenCache();
        const refreshed = await this.getToken(true);
        return this.request(method, payload, refreshed);
      }
      throw error;
    }
  }

  private async request(
    method: AllowedMethod,
    payload: Record<string, unknown>,
    token: string,
  ): Promise<Record<string, unknown>> {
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
            isAuthError: true,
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
        const isAuthError = /auth|token|sid|login|unauthorized/i.test(
          `${reason} ${description}`,
        );
        const authHint = isAuthError
          ? " (Note: iCount API tokens expire every 30 days.)"
          : "";
        throw new ICountApiError(`iCount API error on ${method}: ${description}${authHint}`, {
          reason,
          details: parsed,
          isAuthError,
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
