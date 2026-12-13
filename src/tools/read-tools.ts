import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ICountClient } from "../icount-client.js";
import {
  dedupeDocuments,
  filterClients,
  type GenericRecord,
  normalizeClientList,
  splitDateRange,
} from "../validators.js";
import { compactObject, errorResult, jsonResult } from "./helpers.js";

const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

function extractDocuments(response: Record<string, unknown>): GenericRecord[] {
  const candidate = response.results_list ?? response.docs ?? response.results;
  if (Array.isArray(candidate)) {
    return candidate.filter(
      (item): item is GenericRecord => item !== null && typeof item === "object",
    );
  }
  if (candidate && typeof candidate === "object") {
    return Object.values(candidate as Record<string, unknown>).filter(
      (item): item is GenericRecord => item !== null && typeof item === "object",
    );
  }
  return [];
}

function matchesBankAccount(doc: GenericRecord, bankAccountId: number): boolean {
  const bt = doc.banktransfer;
  if (!bt) return false;
  const target = String(bankAccountId);

  if (Array.isArray(bt)) {
    return bt.some(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        String((entry as GenericRecord).account ?? (entry as GenericRecord).bank_account ?? "") ===
          target,
    );
  }
  if (typeof bt === "object") {
    const rec = bt as GenericRecord;
    return String(rec.account ?? rec.bank_account ?? "") === target;
  }
  return false;
}

export function registerReadTools(server: McpServer, client: ICountClient): void {
  server.registerTool(
    "icount_client_search",
    {
      title: "Search iCount Clients",
      description:
        "Fetches clients via client/get_list and filters locally by free-text query, name, Israeli ID / VAT ID, email, phone, or client_id (working around iCount's server-side get_list ignoring search filters).",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe("Free-text match across name, email, VAT/ID, phone, notes"),
        name: z.string().optional().describe("Substring match on client name"),
        vat_id: z
          .string()
          .optional()
          .describe("Israeli ID / H.P. / VAT ID (leading zeros handled)"),
        email: z.string().optional().describe("Substring match on client email"),
        phone: z.string().optional().describe("Substring match on phone or mobile"),
        client_id: z
          .union([z.string(), z.number()])
          .optional()
          .describe("Exact iCount client_id"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .default(50)
          .describe("Max matching clients to return (default 50)"),
        offset: z
          .number()
          .int()
          .min(0)
          .default(0)
          .describe("Pagination offset into matching results"),
      },
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      try {
        const res = await client.callRead("client/get_list", {
          list_type: "array",
        });
        const allClients = normalizeClientList(res.clients ?? res.results ?? []);
        const filtered = filterClients(allClients, {
          query: args.query,
          name: args.name,
          vatId: args.vat_id,
          email: args.email,
          phone: args.phone,
          clientId: args.client_id,
          limit: args.limit,
          offset: args.offset,
        });

        return jsonResult({
          total_clients_in_account: allClients.length,
          total_matched: filtered.totalMatched,
          returned: filtered.clients.length,
          offset: args.offset,
          clients: filtered.clients,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_client_info",
    {
      title: "Get iCount Client Info",
      description:
        "Retrieves full details for a single iCount client via client/info using client_id, vat_id, email, or client_name.",
      inputSchema: {
        client_id: z.union([z.string(), z.number()]).optional(),
        vat_id: z.string().optional(),
        email: z.string().optional(),
        client_name: z.string().optional(),
      },
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      try {
        const payload = compactObject({
          client_id: args.client_id,
          vat_id: args.vat_id,
          email: args.email,
          client_name: args.client_name,
        });
        if (Object.keys(payload).length === 0) {
          throw new Error(
            "Provide at least one identifier: client_id, vat_id, email, or client_name.",
          );
        }
        const res = await client.callRead("client/info", payload);
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_doc_search",
    {
      title: "Search iCount Documents",
      description:
        "Searches accounting documents via doc/search. Automatically splits date ranges into narrow windows (default 4 days) to avoid iCount's ~100-result too_many_results limit, and supports detail_level=10 (for banktransfer reconciliation) and optional local bank_account_id filtering.",
      inputSchema: {
        start_date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
          .optional()
          .describe("Start date (YYYY-MM-DD, inclusive)"),
        end_date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
          .optional()
          .describe("End date (YYYY-MM-DD, inclusive)"),
        doctype: z
          .string()
          .optional()
          .describe("Document type (e.g. trec, receipt, invoice, invrec)"),
        client_id: z
          .union([z.string(), z.number()])
          .optional()
          .describe("Filter by iCount client_id"),
        docnum: z
          .union([z.string(), z.number()])
          .optional()
          .describe("Specific document number"),
        detail_level: z
          .number()
          .int()
          .min(1)
          .max(10)
          .default(10)
          .describe(
            "iCount detail_level (10 includes banktransfer account, sum, and date)",
          ),
        window_days: z
          .number()
          .int()
          .min(1)
          .max(366)
          .default(4)
          .describe(
            "Max days per API call when both start_date and end_date are set (default 4)",
          ),
        bank_account_id: z
          .number()
          .int()
          .optional()
          .describe(
            "Optional local filter matching banktransfer.account (requires detail_level=10)",
          ),
        max_results: z
          .number()
          .int()
          .min(1)
          .max(2000)
          .default(500)
          .describe("Maximum merged documents to return (default 500)"),
      },
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      try {
        const basePayload = compactObject({
          doctype: args.doctype,
          client_id: args.client_id,
          docnum: args.docnum,
          detail_level: args.detail_level,
        });

        let docs: GenericRecord[] = [];
        let windowsQueried = 1;

        if (args.start_date && args.end_date) {
          const windows = splitDateRange(
            args.start_date,
            args.end_date,
            args.window_days,
          );
          windowsQueried = windows.length;
          for (const win of windows) {
            const res = await client.callRead("doc/search", {
              ...basePayload,
              start_date: win.startDate,
              end_date: win.endDate,
            });
            docs.push(...extractDocuments(res));
          }
          docs = dedupeDocuments(docs);
        } else {
          const res = await client.callRead(
            "doc/search",
            compactObject({
              ...basePayload,
              start_date: args.start_date,
              end_date: args.end_date,
            }),
          );
          docs = dedupeDocuments(extractDocuments(res));
        }

        if (args.bank_account_id !== undefined) {
          docs = docs.filter((d) => matchesBankAccount(d, args.bank_account_id!));
        }

        const totalFound = docs.length;
        const truncated = totalFound > args.max_results;
        const returnedDocs = truncated ? docs.slice(0, args.max_results) : docs;

        return jsonResult({
          windows_queried: windowsQueried,
          total_found: totalFound,
          returned: returnedDocs.length,
          truncated,
          results: returnedDocs,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_doc_info",
    {
      title: "Get iCount Document Info",
      description:
        "Retrieves full metadata, line items, and payment details for a specific document via doc/info.",
      inputSchema: {
        doctype: z
          .string()
          .min(1)
          .describe("Document type (e.g. trec, receipt, invoice, invrec)"),
        docnum: z
          .union([z.string(), z.number()])
          .describe("Document serial number"),
        get_doc_url: z
          .boolean()
          .optional()
          .describe("Include PDF URL in response if supported"),
      },
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      try {
        const res = await client.callRead(
          "doc/info",
          compactObject({
            doctype: args.doctype,
            docnum: args.docnum,
            get_doc_url: args.get_doc_url ? 1 : undefined,
          }),
        );
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_doc_get_url",
    {
      title: "Get iCount Document PDF URL",
      description:
        "Retrieves the download/view URL for an existing iCount document via doc/get_doc_url.",
      inputSchema: {
        doctype: z.string().min(1).describe("Document type"),
        docnum: z.union([z.string(), z.number()]).describe("Document serial number"),
        pdf_lang: z
          .enum(["he", "en"])
          .optional()
          .describe("Optional PDF language"),
        copy: z
          .boolean()
          .optional()
          .describe("Request copy PDF instead of original"),
      },
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      try {
        const res = await client.callRead(
          "doc/get_doc_url",
          compactObject({
            doctype: args.doctype,
            docnum: args.docnum,
            pdf_lang: args.pdf_lang,
            copy: args.copy ? 1 : undefined,
          }),
        );
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_doc_types",
    {
      title: "List iCount Document Types",
      description: "Lists supported document types in the iCount account via doc/types.",
      inputSchema: {},
      annotations: READ_ANNOTATIONS,
    },
    async () => {
      try {
        const res = await client.callRead("doc/types", {});
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_income_type_list",
    {
      title: "List iCount Income Types",
      description:
        "Lists all configured income types (income_type_id and names) via income_type/get_list.",
      inputSchema: {},
      annotations: READ_ANNOTATIONS,
    },
    async () => {
      try {
        const res = await client.callRead("income_type/get_list", {});
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_bank_accounts",
    {
      title: "List iCount Bank Accounts",
      description:
        "Lists configured bank accounts (and their internal iCount account IDs) via bank/accounts.",
      inputSchema: {},
      annotations: READ_ANNOTATIONS,
    },
    async () => {
      try {
        const res = await client.callRead("bank/accounts", {});
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_paypage_list",
    {
      title: "List iCount Payment Pages",
      description: "Lists payment pages configured in iCount via paypage/get_list.",
      inputSchema: {},
      annotations: READ_ANNOTATIONS,
    },
    async () => {
      try {
        const res = await client.callRead("paypage/get_list", {});
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_paypage_info",
    {
      title: "Get iCount Payment Page Info",
      description: "Retrieves details for a specific payment page via paypage/info.",
      inputSchema: {
        page_id: z
          .union([z.string(), z.number()])
          .describe("iCount payment page ID"),
      },
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      try {
        const res = await client.callRead("paypage/info", {
          page_id: args.page_id,
        });
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );
}
