import type { ExtractedDocument, ExtractedValue, Row } from "../src/index.js";

let n = 0;
export const v = <T>(value: T | null, grounded = true): ExtractedValue<T> => ({
  value,
  grounding: grounded && value !== null ? [`p1-w${String(++n).padStart(4, "0")}`] : [],
});

/** Build a statement from compact rows: [date, narration, debit, credit, balance] in rupees. */
export function statement(
  opening: number,
  closing: number,
  rows: Array<[string, string, number | null, number | null, number]>,
  profileState: ExtractedDocument["profileState"] = "trusted",
): ExtractedDocument {
  const r = (x: number | null) => (x === null ? null : Math.round(x * 100));
  return {
    documentType: "bank_statement",
    version: 1,
    profileState,
    fields: {
      account_number: v("50100012345678"),
      ifsc: v("HDFC0001234"),
      period_from: v("2024-04-01"),
      period_to: v("2024-04-30"),
      opening_balance: v(r(opening)),
      closing_balance: v(r(closing)),
    },
    rows: rows.map(([date, narration, debit, credit, balance]): Row => ({
      date: v(date), narration: v(narration), debit: v(r(debit)), credit: v(r(credit)), balance: v(r(balance)),
    })),
  };
}
