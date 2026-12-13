import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ICountApiError } from "../icount-client.js";

export function jsonResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function errorResult(error: unknown): CallToolResult {
  if (error instanceof ICountApiError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              error: error.message,
              ...(error.statusCode !== undefined
                ? { statusCode: error.statusCode }
                : {}),
              ...(error.reason ? { reason: error.reason } : {}),
              ...(error.details ? { details: error.details } : {}),
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            error: error instanceof Error ? error.message : String(error),
          },
          null,
          2,
        ),
      },
    ],
  };
}

export function compactObject(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    if (val !== undefined) {
      out[key] = val;
    }
  }
  return out;
}
