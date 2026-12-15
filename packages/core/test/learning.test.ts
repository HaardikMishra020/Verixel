import { describe, expect, it } from "vitest";
import {
  bankStatement, exampleRegion, findKnownLabels, linesOf, readWithProfile, syntheticProfile, syntheticStatement,
  type KnownAlias,
} from "../src/index.js";

const alias = (kind: KnownAlias["kind"], field: string, label: string, extra: Partial<KnownAlias> = {}): KnownAlias =>
  ({ kind, field, label, state: "trusted", layouts: 1, ...extra });

describe("known labels on a new layout", () => {
  const { model } = syntheticStatement({ rows: 10, seed: 3 });

  it("finds the column labels on the table header line, and header fields on page 1", () => {
    const found = findKnownLabels(model, [
      alias("column", "date", "Date"), alias("column", "debit", "Withdrawal"), alias("column", "credit", "Deposit"),
      alias("column", "balance", "Balance"), alias("column", "narration", "Narration"),
      alias("column", "debit", "Debits"), // a label of another bank: not on this page
      alias("field", "account_number", "A/c No"), alias("field", "account_number", "Account No"),
      alias("field", "closing_balance", "Closing Balance"),
    ]);
    const cols = found.filter((f) => f.kind === "column");
    expect(Object.fromEntries(cols.map((f) => [f.field, f.label]))).toEqual({
      date: "Date", debit: "Withdrawal", credit: "Deposit", balance: "Balance", narration: "Narration",
    });
    expect(new Set(cols.map((f) => f.lineId)).size).toBe(1);
    const header = linesOf(model).find((l) => l.id === cols[0]!.lineId)!;
    expect(header.text).toContain("Withdrawal");
    expect(found.find((f) => f.field === "account_number")).toMatchObject({ label: "Account No", page: 1 });
    expect(found.find((f) => f.field === "closing_balance")?.page).toBe(model.pages.length);
  });

  it("gives overlapping words to the longer label, and needs two columns to call a line a header", () => {
    const found = findKnownLabels(model, [
      alias("column", "opening", "Balance"), alias("column", "balance", "Opening Balance"), alias("column", "date", "Date"),
    ]);
    // "Opening Balance: 10,000.00" has only one column's words, so the header line is the table's.
    expect(found.find((f) => f.field === "balance")).toBeUndefined();
    expect(found.find((f) => f.field === "opening")?.label).toBe("Balance");
    expect(findKnownLabels(model, [alias("column", "date", "Date")])).toEqual([]);
  });

  it("never matches inside a longer word", () => {
    expect(findKnownLabels(model, [alias("column", "date", "Dat"), alias("column", "debit", "Withdraw")])).toEqual([]);
  });
});

describe("the region a corrected example keeps", () => {
  const { model } = syntheticStatement({ rows: 10, seed: 3 });
  const read = readWithProfile(model, syntheticProfile, bankStatement);

  it("is the lines that hold the value, with their box", () => {
    const row = read.doc.rows[2]!;
    const r = exampleRegion(model, row.narration!.grounding)!;
    expect(r.page).toBe(1);
    expect(r.lines.join(" ")).toContain(String(row.narration!.value).split("/")[0]);
    expect(r.bbox).not.toBeNull();
    const [x0, y0, x1, y1] = r.bbox!;
    expect(x1).toBeGreaterThan(x0);
    expect(y1).toBeGreaterThan(y0);
  });

  it("is nothing when there is nothing on the page", () => {
    expect(exampleRegion(model, [])).toBeNull();
    expect(exampleRegion(model, ["no-such-id"])).toBeNull();
  });
});
