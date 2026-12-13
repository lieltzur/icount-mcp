import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  dedupeDocuments,
  filterClients,
  normalizeClientList,
  splitDateRange,
  validateIsraeliId,
} from "../src/validators.js";

describe("validateIsraeliId", () => {
  it("accepts valid 9-digit synthetic Israeli IDs", () => {
    const res = validateIsraeliId("123456782");
    assert.equal(res.valid, true);
    assert.equal(res.normalized, "123456782");
  });

  it("pads shorter valid IDs with leading zeros", () => {
    const res = validateIsraeliId("12345674");
    assert.equal(res.valid, true);
    assert.equal(res.normalized, "012345674");
  });

  it("strips spaces and hyphens before validating", () => {
    const res = validateIsraeliId("123-456-782");
    assert.equal(res.valid, true);
    assert.equal(res.normalized, "123456782");
  });

  it("rejects invalid check digit", () => {
    const res = validateIsraeliId("123456789");
    assert.equal(res.valid, false);
    assert.match(res.reason ?? "", /check digit/i);
  });

  it("rejects all-zero and non-numeric inputs", () => {
    assert.equal(validateIsraeliId("000000000").valid, false);
    assert.equal(validateIsraeliId("12345abc9").valid, false);
    assert.equal(validateIsraeliId("1234").valid, false);
  });
});

describe("splitDateRange", () => {
  it("splits an 11-day range into 4-day inclusive windows", () => {
    const windows = splitDateRange("2026-01-01", "2026-01-11", 4);
    assert.deepEqual(windows, [
      { startDate: "2026-01-01", endDate: "2026-01-04" },
      { startDate: "2026-01-05", endDate: "2026-01-08" },
      { startDate: "2026-01-09", endDate: "2026-01-11" },
    ]);
  });

  it("handles single-day ranges", () => {
    assert.deepEqual(splitDateRange("2026-02-28", "2026-02-28", 4), [
      { startDate: "2026-02-28", endDate: "2026-02-28" },
    ]);
  });

  it("rejects inverted or invalid calendar dates", () => {
    assert.throws(() => splitDateRange("2026-03-10", "2026-03-01", 4));
    assert.throws(() => splitDateRange("2026-02-30", "2026-03-01", 4));
  });
});

describe("normalizeClientList & filterClients", () => {
  const sampleMap = {
    "101": {
      client_name: "Dana Example",
      vat_id: "012345674",
      email: "dana@example.org",
      mobile: "050-1112233",
    },
    "102": {
      client_name: "Avi Synthetic",
      vat_id: "123456782",
      email: "avi@example.org",
      phone: "02-5550000",
    },
  };

  it("normalizes object-keyed client maps into arrays with client_id", () => {
    const list = normalizeClientList(sampleMap);
    assert.equal(list.length, 2);
    assert.equal(list[0]?.client_id, "101");
  });

  it("filters by name, email, VAT ID without leading zero, and free-text query", () => {
    const list = normalizeClientList(sampleMap);

    assert.equal(filterClients(list, { name: "dana" }).totalMatched, 1);
    assert.equal(filterClients(list, { vatId: "12345674" }).totalMatched, 1);
    assert.equal(filterClients(list, { email: "avi@example" }).totalMatched, 1);
    assert.equal(filterClients(list, { phone: "0501112233" }).totalMatched, 1);
    assert.equal(filterClients(list, { query: "synthetic" }).totalMatched, 1);
  });
});

describe("dedupeDocuments", () => {
  it("deduplicates by doctype and docnum while preserving order", () => {
    const docs = [
      { doctype: "trec", docnum: 1001, sum: 100 },
      { doctype: "trec", docnum: 1001, sum: 100 },
      { doctype: "receipt", docnum: 1001, sum: 50 },
    ];
    const unique = dedupeDocuments(docs);
    assert.equal(unique.length, 2);
    assert.equal(unique[0]?.doctype, "trec");
    assert.equal(unique[1]?.doctype, "receipt");
  });
});
