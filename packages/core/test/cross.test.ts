import { describe, expect, it } from "vitest";
import {
  bankStatement, computeStatuses, crossStatementChecks, DEFAULT_CHECK_SETTINGS, runChecks, statementFacts,
  type ExtractedDocument, type Row,
} from "../src/index.js";

const v = (value: unknown) => ({ raw: String(value), value, grounding: ["e"], page: 1 });
const row = (date: string, narration: string, debit: number | null, credit: number | null, balance: number): Row => ({
  date: v(date), narration: v(narration), debit: debit === null ? { value: null, grounding: [], page: 1 } : v(debit),
  credit: credit === null ? { value: null, grounding: [], page: 1 } : v(credit), balance: v(balance),
});
function statement(from: string, to: string, opening: number, rows: Row[], account = "000012345678"): ExtractedDocument {
  const closing = rows.length ? (rows.at(-1)!.balance!.value as number) : opening;
  return {
    documentType: "bank_statement", version: 1, profileState: "trusted", rows,
    fields: { account_number: v(account), period_from: v(from), period_to: v(to), opening_balance: v(opening), closing_balance: v(closing), ifsc: v("SYNB0001234") },
  };
}
const facts = (doc: ExtractedDocument, name: string, approved = true) => statementFacts(doc, { documentId: name, name, approved })!;
const s = DEFAULT_CHECK_SETTINGS;

const april = statement("2024-04-01", "2024-04-30", 10_000_00, [
  row("2024-04-03", "ATM WDL", 2_000_00, null, 8_000_00),
  row("2024-04-28", "NEFT CR SALARY", null, 50_000_00, 58_000_00),
]);
const may = statement("2024-05-01", "2024-05-31", 58_000_00, [row("2024-05-05", "RENT", 20_000_00, null, 38_000_00)]);

describe("checks across statements", () => {
  it("passes when the statement before closes where this one opens, and the one after opens where it closes", () => {
    const r = crossStatementChecks(april, [facts(may, "may.pdf")], s);
    expect(r).toEqual([expect.objectContaining({ checkId: "ledger.continuity_next", outcome: "passed" })]);
    expect(crossStatementChecks(may, [facts(april, "april.pdf")], s))
      .toEqual([expect.objectContaining({ checkId: "ledger.continuity_previous", outcome: "passed" })]);
  });

  it("fails the opening balance when it does not continue from the statement before", () => {
    const badMay = statement("2024-05-01", "2024-05-31", 85_000_00, [row("2024-05-05", "RENT", 20_000_00, null, 65_000_00)]);
    const results = runChecks(badMay, bankStatement, s, { others: [facts(april, "april.pdf")] });
    const statuses = computeStatuses(badMay, results);
    expect(statuses.get("field:opening_balance")).toMatchObject({ status: "check_failed", reason: expect.stringContaining("april.pdf (2024-04-01 to 2024-04-30, approved), closes at 58,000.00") });
    // Its own arithmetic still holds, so the rows stay verified.
    expect(statuses.get("row:0:balance")!.status).toBe("verified");
  });

  it("reports a gap between periods on the period, without failing anything", () => {
    const june = statement("2024-06-01", "2024-06-30", 38_000_00, [row("2024-06-02", "UPI", 1_000_00, null, 37_000_00)]);
    const results = runChecks(june, bankStatement, s, { others: [facts(april, "april.pdf")] });
    const gap = results.find((r) => r.checkId === "ledger.period_gap")!;
    expect(gap).toMatchObject({ outcome: "attention", message: expect.stringContaining("no statement covers 2024-05-01 to 2024-05-31") });
    const statuses = computeStatuses(june, results);
    expect(statuses.get("field:period_from")!.status).toBe("needs_look");
    expect([...statuses.values()].some((x) => x.status === "check_failed")).toBe(false);
  });

  it("flags an overlap and each transaction that is on both statements, once per copy", () => {
    const midApril = statement("2024-04-15", "2024-05-15", 8_000_00, [
      row("2024-04-28", "NEFT CR  salary", null, 50_000_00, 58_000_00),
      row("2024-05-05", "RENT", 20_000_00, null, 38_000_00),
      row("2024-05-05", "RENT", 20_000_00, null, 18_000_00),
    ]);
    const r = crossStatementChecks(midApril, [facts(april, "april.pdf"), facts(may, "may.pdf")], s);
    expect(r.filter((x) => x.checkId === "ledger.period_overlap")).toHaveLength(2);
    const repeated = r.filter((x) => x.checkId === "ledger.repeated_across_statements");
    // The salary is on April (narration compared without case or extra spaces); one of the two rents is on May.
    expect(repeated.map((x) => x.location!.row)).toEqual([0, 1]);
    expect(repeated[0]!.covers).toContain("row:0:credit");
  });

  it("ignores other accounts, masked account numbers, and statements without a period", () => {
    const other = statement("2024-05-01", "2024-05-31", 1, [], "999912345678");
    const masked = statement("2024-05-01", "2024-05-31", 1, [], "XXXXXXXX5678");
    expect(crossStatementChecks(april, [facts(other, "o"), facts(masked, "m")], s)).toEqual([]);
    const noPeriod = { ...april, fields: { ...april.fields, period_to: { value: null, grounding: [], page: 1 } } };
    expect(statementFacts(noPeriod, { documentId: "x", name: "x", approved: false })).toBeNull();
    expect(crossStatementChecks(noPeriod, [facts(may, "may.pdf")], s)).toEqual([]);
  });
});
