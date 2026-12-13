export interface DateWindow {
  startDate: string;
  endDate: string;
}

export interface ClientFilterOptions {
  query?: string;
  name?: string;
  vatId?: string;
  email?: string;
  phone?: string;
  clientId?: string | number;
  limit?: number;
  offset?: number;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates an Israeli ID / company / non-profit registration number (9-digit check digit).
 * Pads numbers of 5-8 digits with leading zeros before checking.
 */
export function validateIsraeliId(rawId: string): {
  valid: boolean;
  normalized: string;
  reason?: string;
} {
  const digits = rawId.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(digits)) {
    return { valid: false, normalized: digits, reason: "ID must contain digits only" };
  }
  if (digits.length < 5 || digits.length > 9) {
    return {
      valid: false,
      normalized: digits,
      reason: "Israeli ID must be between 5 and 9 digits",
    };
  }
  const normalized = digits.padStart(9, "0");
  if (/^0+$/.test(normalized)) {
    return { valid: false, normalized, reason: "Israeli ID cannot be all zeros" };
  }

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const digit = Number(normalized[i]);
    const weight = (i % 2) + 1;
    let step = digit * weight;
    if (step > 9) {
      step -= 9;
    }
    sum += step;
  }

  if (sum % 10 !== 0) {
    return {
      valid: false,
      normalized,
      reason: "Invalid Israeli ID check digit",
    };
  }

  return { valid: true, normalized };
}

function parseIsoDateUtc(dateStr: string): Date {
  if (!ISO_DATE_RE.test(dateStr)) {
    throw new Error(`Invalid date "${dateStr}". Expected YYYY-MM-DD.`);
  }
  const [yStr, mStr, dStr] = dateStr.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw new Error(`Calendar date "${dateStr}" does not exist.`);
  }
  return dt;
}

function formatIsoDateUtc(dt: Date): string {
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Splits an inclusive [startDate, endDate] range into consecutive inclusive windows
 * of at most `windowDays` days (default 4) to avoid iCount's `too_many_results` limit.
 */
export function splitDateRange(
  startDate: string,
  endDate: string,
  windowDays = 4,
): DateWindow[] {
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 366) {
    throw new Error("windowDays must be an integer between 1 and 366.");
  }

  const start = parseIsoDateUtc(startDate);
  const end = parseIsoDateUtc(endDate);
  if (start.getTime() > end.getTime()) {
    throw new Error(`start_date (${startDate}) cannot be after end_date (${endDate}).`);
  }

  const windows: DateWindow[] = [];
  const DAY_MS = 86_400_000;
  let cursor = start.getTime();
  const endMs = end.getTime();

  while (cursor <= endMs) {
    const chunkEnd = Math.min(cursor + (windowDays - 1) * DAY_MS, endMs);
    windows.push({
      startDate: formatIsoDateUtc(new Date(cursor)),
      endDate: formatIsoDateUtc(new Date(chunkEnd)),
    });
    cursor = chunkEnd + DAY_MS;
  }

  return windows;
}

export type GenericRecord = Record<string, unknown>;

/**
 * iCount's `client/get_list` may return clients as an array or as an object keyed by client_id.
 */
export function normalizeClientList(rawClients: unknown): GenericRecord[] {
  if (Array.isArray(rawClients)) {
    return rawClients.filter(
      (item): item is GenericRecord => item !== null && typeof item === "object",
    );
  }
  if (rawClients && typeof rawClients === "object") {
    return Object.entries(rawClients as Record<string, unknown>)
      .filter(([, val]) => val !== null && typeof val === "object")
      .map(([key, val]) => {
        const rec = val as GenericRecord;
        return rec.client_id !== undefined ? rec : { client_id: key, ...rec };
      });
  }
  return [];
}

function asLowerString(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim().toLowerCase();
}

function digitsOnly(value: unknown): string {
  return asLowerString(value).replace(/\D/g, "");
}

function matchesNeedle(haystack: unknown, needle: string): boolean {
  return asLowerString(haystack).includes(needle);
}

/**
 * Filters a normalized client list locally because iCount's `client/get_list` ignores search params.
 */
export function filterClients(
  clients: GenericRecord[],
  options: ClientFilterOptions,
): { totalMatched: number; clients: GenericRecord[] } {
  const queryNeedle = options.query?.trim().toLowerCase();
  const nameNeedle = options.name?.trim().toLowerCase();
  const vatNeedle = options.vatId ? digitsOnly(options.vatId) : "";
  const emailNeedle = options.email?.trim().toLowerCase();
  const phoneNeedle = options.phone ? digitsOnly(options.phone) : "";
  const idNeedle =
    options.clientId !== undefined ? String(options.clientId).trim() : "";

  const matched = clients.filter((c) => {
    if (idNeedle && String(c.client_id ?? "").trim() !== idNeedle) {
      return false;
    }

    if (nameNeedle) {
      const nameHit =
        matchesNeedle(c.client_name, nameNeedle) ||
        matchesNeedle(c.first_name, nameNeedle) ||
        matchesNeedle(c.last_name, nameNeedle) ||
        matchesNeedle(
          `${String(c.first_name ?? "")} ${String(c.last_name ?? "")}`,
          nameNeedle,
        );
      if (!nameHit) return false;
    }

    if (vatNeedle) {
      const candidateVat = digitsOnly(c.vat_id ?? c.hp ?? c.id_num);
      const strippedNeedle = vatNeedle.replace(/^0+/, "") || vatNeedle;
      const strippedCandidate = candidateVat.replace(/^0+/, "") || candidateVat;
      if (
        !candidateVat.includes(vatNeedle) &&
        !strippedCandidate.includes(strippedNeedle)
      ) {
        return false;
      }
    }

    if (emailNeedle) {
      const emailHit =
        matchesNeedle(c.email, emailNeedle) ||
        matchesNeedle(c.email_2, emailNeedle);
      if (!emailHit) return false;
    }

    if (phoneNeedle) {
      const phones = [c.phone, c.mobile, c.phone_2, c.fax].map(digitsOnly);
      if (!phones.some((p) => p.includes(phoneNeedle))) {
        return false;
      }
    }

    if (queryNeedle) {
      const queryDigits = digitsOnly(queryNeedle);
      const combinedFields = [
        c.client_id,
        c.client_name,
        c.first_name,
        c.last_name,
        c.vat_id,
        c.hp,
        c.email,
        c.phone,
        c.mobile,
        c.notes,
      ];
      const textHit = combinedFields.some((f) => matchesNeedle(f, queryNeedle));
      const digitHit =
        queryDigits.length >= 4 &&
        combinedFields.some((f) => digitsOnly(f).includes(queryDigits));
      if (!textHit && !digitHit) return false;
    }

    return true;
  });

  const offset = Math.max(0, options.offset ?? 0);
  const limit = Math.max(1, Math.min(options.limit ?? 50, 500));

  return {
    totalMatched: matched.length,
    clients: matched.slice(offset, offset + limit),
  };
}

/**
 * Deduplicates documents returned across chunked `doc/search` calls.
 */
export function dedupeDocuments(docs: GenericRecord[]): GenericRecord[] {
  const seen = new Set<string>();
  const out: GenericRecord[] = [];

  for (const doc of docs) {
    const key =
      doc.doctype !== undefined && doc.docnum !== undefined
        ? `${String(doc.doctype)}:${String(doc.docnum)}`
        : doc.doc_id !== undefined
          ? `id:${String(doc.doc_id)}`
          : JSON.stringify(doc);

    if (!seen.has(key)) {
      seen.add(key);
      out.push(doc);
    }
  }

  return out;
}
