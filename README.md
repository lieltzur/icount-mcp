# icount-mcp

An open-source **Model Context Protocol (MCP)** server for the [iCount API v3](https://www.icount.co.il/) built with **OS Keychain / Windows Credential Manager** secret storage, **read-only-by-default** safety, dry-run writes, automatic chunking around iCount API quirks, Israeli ID validation, and append-only JSONL audit logging.

> Compatible with **Google Antigravity**, **Claude Desktop**, **Claude Code**, **Cursor**, and any standard MCP stdio client.

## Features

- **OS Keychain secret storage (no plaintext token on disk):**
  - Native support for **Windows Credential Manager** (`advapi32.dll` via DPAPI), **macOS Keychain** (`security`), and **Linux Secret Service** (`secret-tool`) with zero native addon builds.
  - Built-in CLI (`icount-mcp token set / status / delete`) with hidden input or file migration (`--from-file`).
  - Automatic cache refresh on `401` so rotating iCount's 30-day API token takes effect immediately without restarting your MCP client.
- **Read-only by default:** Write tools are not registered unless you explicitly set `ICOUNT_ENABLE_WRITE=true`.
- **Hard allowlist:** Only 10 read endpoints and 4 write endpoints are permitted. Destructive/cancel/delete endpoints are never exposed.
- **Built-in iCount v3 ergonomics:**
  - `icount_client_search` fetches `client/get_list` and filters locally by name, Israeli ID / VAT ID, email, phone, or free-text query (working around iCount's `client/get_list` ignoring search parameters).
  - `icount_doc_search` automatically splits date ranges into narrow windows (default 4 days) to avoid iCount's ~100-result `too_many_results` limit, supports `detail_level: 10` (for `banktransfer` reconciliation), and optionally filters by `bank_account_id`.
- **Safe guarded writes (when enabled):**
  - Every write tool supports `dry_run: true` to preview the exact payload before execution.
  - `icount_client_create` & `icount_client_update` validate 9-digit Israeli ID / H.P. / Amuta check digits by default.
  - `icount_doc_create` requires a unique `sanity_string` idempotency key to prevent accidental duplicate fiscal documents.
  - Optional append-only JSONL audit log (`ICOUNT_WRITE_LOG_PATH`) that records every executed write without ever logging API tokens.

## Tools

### Read-Only Tools (Always Available — 10)

| Tool | iCount API Method | Description |
| :--- | :--- | :--- |
| `icount_client_search` | `client/get_list` | Fetch clients and filter locally by query, name, VAT/ID, email, phone, or `client_id` |
| `icount_client_info` | `client/info` | Get full details for a specific client |
| `icount_doc_search` | `doc/search` | Search documents with automatic narrow date-window chunking and optional `bank_account_id` filter |
| `icount_doc_info` | `doc/info` | Get full document metadata, items, and payment info |
| `icount_doc_get_url` | `doc/get_doc_url` | Get PDF view/download URL for a document |
| `icount_doc_types` | `doc/types` | List document types supported by the account |
| `icount_income_type_list` | `income_type/get_list` | List income types (`income_type_id` and names) |
| `icount_bank_accounts` | `bank/accounts` | List configured bank accounts and their internal IDs |
| `icount_paypage_list` | `paypage/get_list` | List configured payment pages |
| `icount_paypage_info` | `paypage/info` | Get details for a specific payment page |

### Guarded Write Tools (Only Registered When `ICOUNT_ENABLE_WRITE=true` — 4)

| Tool | iCount API Method | Built-in Safeguards |
| :--- | :--- | :--- |
| `icount_client_create` | `client/create` | Israeli ID check-digit validation, optional email omission, `dry_run`, audit log |
| `icount_client_update` | `client/update` | Requires `client_id`, Israeli ID validation, `dry_run`, audit log |
| `icount_doc_create` | `doc/create` | Required `sanity_string` idempotency key, `dry_run`, audit log |
| `icount_doc_email` | `doc/email` | Email an existing document, `dry_run`, audit log |

## Quick Start

### 1. Build from Source

Requirements: **Node.js >= 20**

```bash
git clone https://github.com/lieltzur/icount-mcp.git
cd icount-mcp
npm install
npm run build
npm test
```

### 2. Store Your iCount API Token Securely (Recommended)

Generate an API v3 token inside your iCount account settings, then store it in your OS Keychain (**Windows Credential Manager**, macOS Keychain, or Linux Secret Service):

```bash
# Interactive prompt (token input is hidden)
node dist/index.js token set --target icount-mcp

# Or migrate from an existing local token file (then delete the plaintext file!)
node dist/index.js token set --target icount-mcp --from-file /path/to/icount_token.txt

# Verify status (never prints the token value)
node dist/index.js token status --target icount-mcp

# Remove token from keychain
node dist/index.js token delete --target icount-mcp
```

> **Rotating every 30 days:** Just re-run `node dist/index.js token set --target icount-mcp`. You do not need to restart your MCP client.

### 3. Connect to Your MCP Client

#### Google Antigravity (`~/.gemini/config/mcp_config.json`)

```json
{
  "mcpServers": {
    "icount": {
      "command": "node",
      "args": ["/absolute/path/to/icount-mcp/dist/index.js"],
      "env": {
        "ICOUNT_KEYCHAIN_TARGET": "icount-mcp",
        "ICOUNT_ENABLE_WRITE": "false",
        "ICOUNT_WRITE_LOG_PATH": "/absolute/path/to/icount_write_log.jsonl"
      }
    }
  }
}
```

#### Claude Desktop / Cursor / Claude Code

Add the exact same `mcpServers.icount` block to your client's MCP configuration file (`claude_desktop_config.json`, `.cursor/mcp.json`, or `.mcp.json`).

To enable the 4 guarded write tools, change `"ICOUNT_ENABLE_WRITE"` to `"true"`.

## Environment Variables

| Variable | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `ICOUNT_KEYCHAIN_TARGET` | Recommended | — | OS Keychain / Windows Credential Manager target name (highest priority) |
| `ICOUNT_API_TOKEN_FILE` | Alternative | — | Path to a local file containing the iCount API Bearer token (read dynamically per request) |
| `ICOUNT_API_TOKEN` | Fallback | — | Direct iCount API Bearer token |
| `ICOUNT_ENABLE_WRITE` | No | `false` | Set to `"true"` to register the 4 guarded write tools |
| `ICOUNT_WRITE_LOG_PATH` | No | — | File path for append-only JSONL write audit log |
| `ICOUNT_API_BASE_URL` | No | `https://api.icount.co.il/api/v3.php/` | Override iCount API v3 base URL |
| `ICOUNT_TIMEOUT_MS` | No | `60000` | HTTP request timeout in milliseconds |

## Development

```bash
npm run typecheck
npm run build
npm test
```

## License

[MIT](./LICENSE)
