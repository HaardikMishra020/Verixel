import { describe, expect, it } from "vitest";
import { bankStatement, computeStatuses, defineDocumentType, runChecks, summarise } from "../src/index.js";
import { statement } from "./helpers.js";

const good = () =>
  statement(10_000, 12_350, [
    ["2024-04-02", "NEFT salary", null, 5_000, 15_000],
    ["2024-04-05", "UPI grocer", 1_250.5, null, 13_749.5],
    ["2024-04-09", "ATM cash", 1_399.5, null, 12_350],
  ]);

const run = (doc = good()) => {
  const results = runChecks(doc, bankStatement);
  return { results, statuses: computeStatuses(doc, results) };
};

describe("ledger checks on a clean statement", () => {
  it("passes every check and verifies every amount", () => {
    const { results, statuses } = run();
    expect(results.filter((r) => r.outcome === "failed")).toEqual([]);
    expect(statuses.get("row:1:debit")?.status).toBe("verified");
    expect(statuses.get("row:2:balance")?.status).toBe("verified");
    expect(statuses.get("field:opening_balance")?.status).toBe("verified");
    expect(statuses.get("field:closing_balance")?.status).toBe("verified");
  });

  it("never verifies values no proving check covers", () => {
    const { statuses } = run();
    expect(statuses.get("row:0:narration")?.status).toBe("cannot_check");
    expect(statuses.get("row:0:date")?.status).toBe("cannot_check");
    expect(statuses.get("field:ifsc")?.status).toBe("cannot_check");
  });
});

describe("ledger checks catch errors", () => {
  it("pins a misread digit (8 read as 3) to its row, and later rows still verify", () => {
    const doc = good();
    doc.rows[1]!.debit!.value = 125_050 - 50_000; // 1,250.50 misread as 750.50
    const { statuses, results } = run(doc);
    expect(statuses.get("row:1:debit")?.status).toBe("check_failed");
    expect(statuses.get("row:1:debit")?.reason).toMatch(/expected 14,249.50, read 13,749.50/);
    expect(statuses.get("row:2:debit")?.status).toBe("verified");
    expect(results.find((r) => r.checkId === "ledger.opening_plus_moves_equals_closing")?.outcome).toBe("failed");
  });

  it("catches swapped debit and credit", () => {
    const doc = good();
    const row = doc.rows[0]!;
    [row.debit!.value, row.credit!.value] = [row.credit!.value, row.debit!.value];
    expect(run(doc).statuses.get("row:0:credit")?.status).toBe("check_failed");
  });

  it("catches an invented row", () => {
    const doc = good();
    doc.rows.splice(2, 0, { ...doc.rows[1]! });
    const { statuses } = run(doc);
    expect(statuses.get("row:2:balance")?.status).toBe("check_failed");
  });

  it("catches the Sparrow README example: 23,096.13 + 25.00 shown as 23,552.15", () => {
    const doc = statement(23_096.13, 23_552.15, [["2024-04-10", "Deposit", null, 25, 23_552.15]]);
    const { statuses } = run(doc);
    expect(statuses.get("row:0:balance")?.status).toBe("check_failed");
    expect(statuses.get("row:0:balance")?.reason).toBe("balance chain breaks here: expected 23,121.13, read 23,552.15");
  });

  it("catches a one-paisa difference by default, and allows it only when tolerance is set", () => {
    const doc = good();
    doc.rows[0]!.balance!.value = 1_500_001;
    expect(run(doc).statuses.get("row:0:balance")?.status).toBe("check_failed");
    const lenient = runChecks(doc, bankStatement, { tolerancePaise: 1 });
    expect(computeStatuses(doc, lenient).get("row:0:balance")?.status).not.toBe("check_failed");
  });

  it("flags dates outside the period and out of order", () => {
    const doc = good();
    doc.rows[2]!.date!.value = "2024-05-02";
    doc.rows[1]!.date!.value = "2024-04-01";
    const { statuses } = run(doc);
    expect(statuses.get("row:2:date")?.reason).toMatch(/outside the period/);
    expect(statuses.get("row:1:date")?.reason).toMatch(/out of order/);
  });

  it("flags a row with both debit and credit", () => {
    const doc = good();
    doc.rows[0]!.debit!.value = 100;
    doc.rows[0]!.debit!.grounding = ["p1-w9999"];
    expect(run(doc).results.some((r) => r.checkId.startsWith("rule:") && r.outcome === "failed")).toBe(true);
  });

  it("flags a missing required field", () => {
    const doc = good();
    doc.fields.account_number!.value = null;
    expect(run(doc).statuses.get("field:account_number")?.status).toBe("check_failed");
  });
});

describe("trust caps", () => {
  it("caps every value at Needs a look on a candidate profile", () => {
    const doc = statement(10_000, 15_000, [["2024-04-02", "NEFT", null, 5_000, 15_000]], "candidate");
    const s = summarise(run(doc).statuses);
    expect(s.verified).toBe(0);
    expect(run(doc).statuses.get("row:0:credit")?.status).toBe("needs_look");
  });

  it("never verifies an ungrounded value", () => {
    const doc = good();
    doc.rows[0]!.credit!.grounding = [];
    expect(run(doc).statuses.get("row:0:credit")).toEqual({ status: "needs_look", reason: "not linked to a place on the page" });
  });

  it("puts disagreeing readings at Needs a look even when the chain passes", () => {
    const doc = good();
    doc.rows[0]!.credit!.flags = ["readings_disagree"];
    expect(run(doc).statuses.get("row:0:credit")?.status).toBe("needs_look");
  });

  it("treats a statement with no balance column as unprovable row by row", () => {
    const doc = good();
    for (const r of doc.rows) r.balance!.value = null;
    const { statuses } = run(doc);
    expect(statuses.get("row:0:credit")?.status).not.toBe("verified");
  });
});

describe("definitions", () => {
  it("rejects a rule naming an unknown column", () => {
    expect(() => defineDocumentType({
      name: "x", version: 1, pattern: "ledger", fields: {},
      table: { name: "t", columns: { amount: "money" } },
      checks: [{ rule: "r", compiled: { kind: "exactly_one_of", columns: ["debit", "credit"] } }],
    })).toThrow(/unknown column/);
  });

  it("rejects a ledger with no table", () => {
    expect(() => defineDocumentType({ name: "x", version: 1, pattern: "ledger", fields: {} })).toThrow(/needs a table/);
  });

  it("reports an uncompiled plain-language rule as could not run, never passed", () => {
    const def = defineDocumentType({ ...bankStatement, checks: [{ rule: "ignore B/F rows" }] } as never);
    const r = runChecks(good(), def).find((x) => x.checkId === "rule:ignore B/F rows");
    expect(r?.outcome).toBe("could_not_run");
  });
});
