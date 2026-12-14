import { describe, expect, it } from "vitest";
import { scoreDocument, scoreSet, type ExtractionOutput, type KnownAnswer } from "../src/index.js";

const known: KnownAnswer = {
  id: "t1", file: "t1.pdf", issuer: "Bank A", fileKind: "pdf_text", documentType: "bank_statement",
  fields: { opening_balance: 1000000, closing_balance: 1500000 },
  rows: [
    { date: "2024-04-02", narration: "NEFT", debit: null, credit: 500000, balance: 1500000 },
    { date: "2024-04-03", narration: "UPI", debit: 10000, credit: null, balance: 1490000 },
    { date: "2024-04-04", narration: "UPI", debit: null, credit: 10000, balance: 1500000 },
  ],
};
const out = (rows: KnownAnswer["rows"], status: "verified" | "check_failed" = "verified"): ExtractionOutput => ({
  id: "t1",
  fields: { opening_balance: { value: 1000000, status: "verified" }, closing_balance: { value: 1500000, status: "verified" } },
  rows: rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { value: v, status }]))),
});

describe("scorer", () => {
  it("scores a perfect extraction", () => {
    const s = scoreDocument(known, out(known.rows));
    expect(s).toMatchObject({ wrong: 0, rowsFound: 3, extraRows: 0, silentErrors: 0 });
  });

  it("counts a misread verified value as a silent error, on the same row", () => {
    const rows = structuredClone(known.rows);
    rows[1]!.debit = 60000;
    const s = scoreDocument(known, out(rows));
    expect(s).toMatchObject({ wrong: 1, silentErrors: 1, rowsFound: 3, extraRows: 0 });
  });

  it("counts a flagged wrong value as caught", () => {
    const rows = structuredClone(known.rows);
    rows[1]!.debit = 60000;
    expect(scoreDocument(known, out(rows, "check_failed"))).toMatchObject({ caughtErrors: 1, silentErrors: 0 });
  });

  it("measures row recall and invented rows", () => {
    const s = scoreDocument(known, out([known.rows[0]!, known.rows[2]!]));
    expect(s.rowsFound).toBe(2);
    const t = scoreDocument(known, out([...known.rows, { date: "2024-04-05", narration: "X", debit: 1, credit: null, balance: 1 }]));
    expect(t.extraRows).toBe(1);
    expect(scoreSet([s]).rowRecall).toBeCloseTo(2 / 3);
  });
});
