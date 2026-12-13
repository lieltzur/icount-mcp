import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ICountClient } from "../icount-client.js";
import { validateIsraeliId } from "../validators.js";
import { compactObject, errorResult, jsonResult } from "./helpers.js";

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const docItemSchema = z.object({
  description: z.string().min(1).describe("Line item description"),
  unitprice: z.number().describe("Unit price (numeric)"),
  quantity: z.number().positive().default(1).describe("Quantity (default 1)"),
  income_type_id: z
    .number()
    .int()
    .optional()
    .describe("Optional item-level income_type_id"),
});

const bankTransferSchema = z.object({
  account: z.number().int().describe("iCount bank account ID"),
  sum: z.number().positive().describe("Transferred amount"),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
    .describe("Actual bank transfer date (YYYY-MM-DD)"),
  account_number: z.string().optional(),
  branch: z.string().optional(),
  bank: z.string().optional(),
});

export function registerWriteTools(server: McpServer, client: ICountClient): void {
  server.registerTool(
    "icount_client_create",
    {
      title: "Create iCount Client",
      description:
        "Creates a new client in iCount via client/create. Validates Israeli ID/company check digit by default when vat_id is provided. Omit email if a family member already uses that email in iCount, then pass email_to in doc/create. Supports dry_run=true.",
      inputSchema: {
        client_name: z.string().min(1).describe("Full name or organization name"),
        vat_id: z
          .string()
          .optional()
          .describe("Israeli ID (T.Z.), H.P., or Amuta number"),
        validate_israeli_id: z
          .boolean()
          .default(true)
          .describe("Verify 9-digit Israeli check digit when vat_id is provided"),
        email: z
          .string()
          .email()
          .optional()
          .describe("Client email (omit if shared with another client)"),
        phone: z.string().optional(),
        mobile: z.string().optional(),
        address: z.string().optional(),
        city: z.string().optional(),
        zip: z.string().optional(),
        notes: z.string().optional(),
        dry_run: z
          .boolean()
          .default(false)
          .describe("When true, returns the exact payload without calling iCount"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      try {
        let normalizedVatId = args.vat_id;
        if (args.vat_id && args.validate_israeli_id) {
          const check = validateIsraeliId(args.vat_id);
          if (!check.valid) {
            throw new Error(
              `Invalid Israeli ID "${args.vat_id}": ${check.reason}. Set validate_israeli_id=false for non-Israeli IDs.`,
            );
          }
          normalizedVatId = check.normalized;
        }

        const payload = compactObject({
          client_name: args.client_name,
          vat_id: normalizedVatId,
          email: args.email,
          phone: args.phone,
          mobile: args.mobile,
          address: args.address,
          city: args.city,
          zip: args.zip,
          notes: args.notes,
        });

        const res = await client.callWrite("client/create", payload, {
          dryRun: args.dry_run,
        });
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_client_update",
    {
      title: "Update iCount Client",
      description:
        "Updates an existing client via client/update. Requires client_id. Validates Israeli ID check digit by default when vat_id is updated. Supports dry_run=true.",
      inputSchema: {
        client_id: z
          .union([z.string(), z.number()])
          .describe("Existing iCount client_id"),
        client_name: z.string().min(1).optional(),
        vat_id: z.string().optional(),
        validate_israeli_id: z.boolean().default(true),
        email: z.string().email().optional(),
        phone: z.string().optional(),
        mobile: z.string().optional(),
        address: z.string().optional(),
        city: z.string().optional(),
        zip: z.string().optional(),
        notes: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      try {
        let normalizedVatId = args.vat_id;
        if (args.vat_id && args.validate_israeli_id) {
          const check = validateIsraeliId(args.vat_id);
          if (!check.valid) {
            throw new Error(
              `Invalid Israeli ID "${args.vat_id}": ${check.reason}. Set validate_israeli_id=false for non-Israeli IDs.`,
            );
          }
          normalizedVatId = check.normalized;
        }

        const payload = compactObject({
          client_id: args.client_id,
          client_name: args.client_name,
          vat_id: normalizedVatId,
          email: args.email,
          phone: args.phone,
          mobile: args.mobile,
          address: args.address,
          city: args.city,
          zip: args.zip,
          notes: args.notes,
        });

        if (Object.keys(payload).length <= 1) {
          throw new Error("Provide at least one field to update besides client_id.");
        }

        const res = await client.callWrite("client/update", payload, {
          dryRun: args.dry_run,
        });
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_doc_create",
    {
      title: "Create iCount Document",
      description:
        "Creates an accounting document via doc/create (e.g. trec for donation receipts, receipt for service receipts, invoice, invrec). Requires a unique sanity_string to prevent duplicate documents. Supports dry_run=true.",
      inputSchema: {
        doctype: z
          .string()
          .min(1)
          .describe("Document type (e.g. trec, receipt, invoice, invrec)"),
        client_id: z
          .union([z.string(), z.number()])
          .optional()
          .describe("Existing iCount client_id"),
        client_name: z
          .string()
          .optional()
          .describe("Client name (used if client_id is omitted)"),
        income_type_id: z
          .number()
          .int()
          .optional()
          .describe("Document-level income_type_id"),
        lang: z.enum(["he", "en"]).default("he").describe("Document language"),
        currency_code: z
          .string()
          .default("ILS")
          .describe("ISO currency code (default ILS)"),
        doc_date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
          .optional()
          .describe("Document date (YYYY-MM-DD)"),
        items: z
          .array(docItemSchema)
          .min(1)
          .describe("At least one line item"),
        banktransfer: bankTransferSchema
          .optional()
          .describe("Bank transfer payment details"),
        send_email: z
          .boolean()
          .optional()
          .describe("Whether iCount should email the generated document"),
        email_to: z
          .array(z.string().email())
          .optional()
          .describe("Recipient email(s) when send_email=true"),
        remarks: z.string().optional().describe("Optional document remarks"),
        sanity_string: z
          .string()
          .min(4)
          .describe(
            "Required unique idempotency key to prevent accidental duplicate documents",
          ),
        extra_fields: z
          .record(z.unknown())
          .optional()
          .describe(
            "Optional additional iCount doc/create fields (e.g. cash, cheques, cc)",
          ),
        dry_run: z
          .boolean()
          .default(false)
          .describe("When true, returns the exact payload without calling iCount"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      try {
        if (args.client_id === undefined && !args.client_name) {
          throw new Error("Provide either client_id or client_name.");
        }

        const payload = compactObject({
          ...(args.extra_fields ?? {}),
          doctype: args.doctype,
          client_id: args.client_id,
          client_name: args.client_name,
          income_type_id: args.income_type_id,
          lang: args.lang,
          currency_code: args.currency_code,
          doc_date: args.doc_date,
          items: args.items,
          banktransfer: args.banktransfer,
          send_email:
            args.send_email !== undefined ? (args.send_email ? 1 : 0) : undefined,
          email_to: args.email_to,
          remarks: args.remarks,
          sanity_string: args.sanity_string,
        });

        const res = await client.callWrite("doc/create", payload, {
          dryRun: args.dry_run,
        });
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "icount_doc_email",
    {
      title: "Email Existing iCount Document",
      description:
        "Sends an existing iCount document by email via doc/email. Supports dry_run=true.",
      inputSchema: {
        doctype: z
          .string()
          .min(1)
          .describe("Document type (e.g. trec, receipt, invoice)"),
        docnum: z
          .union([z.string(), z.number()])
          .describe("Existing document serial number"),
        email_to: z
          .union([z.string().email(), z.array(z.string().email()).min(1)])
          .optional()
          .describe("Recipient email(s); defaults to client's saved email if omitted"),
        subject: z.string().optional().describe("Optional custom email subject"),
        body: z.string().optional().describe("Optional custom email message body"),
        dry_run: z
          .boolean()
          .default(false)
          .describe("When true, returns the exact payload without calling iCount"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      try {
        const payload = compactObject({
          doctype: args.doctype,
          docnum: args.docnum,
          email_to: args.email_to,
          subject: args.subject,
          body: args.body,
        });

        const res = await client.callWrite("doc/email", payload, {
          dryRun: args.dry_run,
        });
        return jsonResult(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );
}
