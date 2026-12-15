import { describe, expect, it } from "vitest";
import {
  applyRules, bankStatement, checkRuleFields, evaluateCondition, extractDocument, inject, ruleSchema,
  syntheticProfile, syntheticStatement, type ExtractedDocument, type Row, type Rule,
} from "../src/index.js";

const v = (raw: string, value: unknown = raw, id = raw) => ({ raw, value, grounding: [id], page: 1 });
const empty = { value: null, grounding: [] as string[], page: 1 };
const doc = (rows: Row[]): ExtractedDocument => ({ documentType: "bank_statement", version: 1, fields: {}, rows, profileState: "trusted" });
const rule = (r: Partial<Rule> & Pick<Rule, "condition" | "action">): Rule => ruleSchema.parse({
  id: "r1", documentType: "bank_statement", scope: { issuer: "Synthetic Bank", layoutVersion: 1 }, ...r,
});
const columns = Object.keys(bankStatement.table!.columns);

describe("rule format", () => {
  it("accepts only the fixed conditions and actions", () => {
    expect(() => rule({ condition: { field: "narration", op: "contains", value: "B/F" }, action: { kind: "skip_row" } })).not.toThrow();
    expect(() => rule({ condition: { field: "narration", op: "matches" as never, value: ".*" }, action: { kind: "skip_row" } })).toThrow();
    expect(() => rule({ condition: { field: "narration", op: "is_empty" }, action: { kind: "set_value", field: "debit", value: "100" } as never })).toThrow();
    expect(() => rule({ condition: { field: "narration", op: "is_empty", value: "x" } as never, action: { kind: "skip_row" } })).toThrow();
  });

  it("names columns that are not in the definition", () => {
    expect(checkRuleFields(rule({ condition: { field: "remarks", op: "is_empty" }, action: { kind: "move_value", from: "debit", to: "amount" } }), columns))
      .toEqual(['condition names unknown column "remarks"', 'action names unknown column "amount"']);
    expect(checkRuleFields(rule({ condition: { field: "line", op: "contains", value: "x" }, action: { kind: "swap_values", a: "debit", b: "credit" } }), columns)).toEqual([]);
  });

  it("evaluates conditions ignoring case and extra spaces", () => {
    const row: Row = { narration: v("Opening  Balance B/F"), debit: empty };
    expect(evaluateCondition({ field: "narration", op: "starts_with", value: "opening balance" }, row, "")).toBe(true);
    expect(evaluateCondition({ field: "narration", op: "ends_with", value: "b/f" }, row, "")).toBe(true);
    expect(evaluateCondition({ field: "narration", op: "equals", value: "opening balance b/f" }, row, "")).toBe(true);
    expect(evaluateCondition({ field: "debit", op: "is_empty" }, row, "")).toBe(true);
    expect(evaluateCondition({ all: [{ field: "debit", op: "is_empty" }, { not: { field: "narration", op: "contains", value: "cf" } }] }, row, "")).toBe(true);
    expect(evaluateCondition({ any: [{ field: "debit", op: "not_empty" }, { field: "line", op: "contains", value: "page 2" }] }, row, "… Page 2 …")).toBe(true);
  });
});

describe("rule actions", () => {
  const rows = (): Row[] => [
    { date: v("01/04/2024"), narration: v("SALARY"), debit: empty, credit: v("100.00", 10000, "c1"), balance: v("200.00", 20000) },
    { date: v("02/04/2024"), narration: v("BALANCE B/F"), debit: empty, credit: empty, balance: v("200.00", 20000, "b2") },
    { date: v("03/04/2024"), narration: v("ATM DR"), debit: empty, credit: v("50.00", 5000, "c3"), balance: v("150.00", 15000) },
    { date: empty, narration: v("MG ROAD BRANCH", "MG ROAD BRANCH", "n4"), debit: empty, credit: empty, balance: empty },
  ];

  it("drops a row and flags the row after it while the rule is a candidate", () => {
    const r = applyRules(doc(rows()), [rule({ condition: { field: "narration", op: "contains", value: "B/F" }, action: { kind: "skip_row" } })]);
    expect(r.doc.rows).toHaveLength(3);
    expect(r.changes).toEqual([{ ruleId: "r1", action: "skip_row", row: 1, description: "row 2 dropped",
      refs: ["row:1:date", "row:1:narration", "row:1:debit", "row:1:credit", "row:1:balance"] }]);
    expect(r.doc.rows[1]!.narration!.flags).toContain("new_hint");
    const trusted = applyRules(doc(rows()), [rule({ state: "trusted", condition: { field: "narration", op: "contains", value: "B/F" }, action: { kind: "skip_row" } })]);
    expect(trusted.doc.rows[1]!.narration!.flags).toBeUndefined();
  });

  it("moves a value with its grounding, only into an empty column", () => {
    const r = applyRules(doc(rows()), [rule({ condition: { field: "narration", op: "ends_with", value: "DR" }, action: { kind: "move_value", from: "credit", to: "debit" } })]);
    expect(r.doc.rows[2]!.debit).toMatchObject({ raw: "50.00", value: 5000, grounding: ["c3"] });
    expect(r.doc.rows[2]!.credit!.value).toBeNull();
    expect(r.doc.rows[2]!.debit!.flags).toContain("new_hint");
    expect(r.changes[0]!.description).toBe('row 3: "50.00" moved from credit to debit');
    expect(r.changes[0]!.refs).toEqual(["row:2:credit", "row:2:debit"]);
  });

  it("swaps two columns and clears a value", () => {
    const swapped = applyRules(doc(rows()), [rule({ condition: { field: "narration", op: "equals", value: "salary" }, action: { kind: "swap_values", a: "debit", b: "credit" } })]);
    expect(swapped.doc.rows[0]!.debit!.raw).toBe("100.00");
    expect(swapped.doc.rows[0]!.credit!.value).toBeNull();
    const cleared = applyRules(doc(rows()), [rule({ condition: { field: "narration", op: "contains", value: "B/F" }, action: { kind: "clear_value", field: "balance" } })]);
    expect(cleared.doc.rows[1]!.balance!.value).toBeNull();
    expect(cleared.doc.rows[1]!.balance!.grounding).toEqual([]);
  });

  it("joins a narration-only row to the row above, and never a row with amounts", () => {
    const r = applyRules(doc(rows()), [rule({ condition: { field: "date", op: "is_empty" }, action: { kind: "merge_into_previous" } })]);
    expect(r.doc.rows).toHaveLength(3);
    expect(r.doc.rows[2]!.narration).toMatchObject({ raw: "ATM DR MG ROAD BRANCH", grounding: ["ATM DR", "n4"] });
    const withAmount = applyRules(doc(rows()), [rule({ condition: { field: "narration", op: "contains", value: "B/F" }, action: { kind: "merge_into_previous" } })]);
    expect(withAmount.doc.rows).toHaveLength(4);
    expect(withAmount.unused).toEqual(["r1"]);
  });
});

describe("rules in extraction", () => {
  const { model } = syntheticStatement({ rows: 20, rowsPerPage: 8, seed: 31 });

  it("applies only rules in scope", () => {
    const skipAll = { condition: { field: "date", op: "not_empty" as const }, action: { kind: "skip_row" as const } };
    const other = rule({ ...skipAll, scope: { issuer: "Another Bank", layoutVersion: null } });
    const oldLayout = rule({ ...skipAll, scope: { issuer: "Synthetic Bank", layoutVersion: 2 } });
    const retired = rule({ ...skipAll, state: "retired" });
    const run = extractDocument(model, [syntheticProfile], bankStatement, undefined, undefined, [other, oldLayout, retired]);
    if (run.outcome !== "read") throw new Error(run.outcome);
    expect(run.doc.rows).toHaveLength(20);
    expect(run.ruleChanges).toEqual([]);
  });

  it("a rule fixes a layout quirk; values it touched stay Needs a look until it is trusted", () => {
    const first = extractDocument(model, [syntheticProfile], bankStatement);
    if (first.outcome !== "read") throw new Error(first.outcome);
    const n = first.doc.rows.findIndex((r) => r.debit?.value);
    const { model: bad } = inject(model, { kind: "swap_columns", nth: n });
    const broken = extractDocument(bad, [syntheticProfile], bankStatement);
    if (broken.outcome !== "read") throw new Error(broken.outcome);
    expect(broken.summary.check_failed).toBeGreaterThan(0);

    const narration = first.doc.rows[n]!.narration!.raw!;
    const fix = rule({
      condition: { all: [{ field: "narration", op: "equals", value: narration }, { field: "date", op: "equals", value: first.doc.rows[n]!.date!.raw! }] },
      action: { kind: "swap_values", a: "debit", b: "credit" },
    });
    const fixed = extractDocument(bad, [syntheticProfile], bankStatement, undefined, undefined, [fix]);
    if (fixed.outcome !== "read") throw new Error(fixed.outcome);
    expect(fixed.summary.check_failed).toBe(0);
    expect(fixed.ruleChanges).toHaveLength(1);
    expect(fixed.statuses.get(`row:${n}:debit`)).toMatchObject({ status: "needs_look", reason: expect.stringContaining("candidate") });
    expect(fixed.notes.some((x) => x.startsWith("rules changed 1 thing(s)"))).toBe(true);

    const trusted = extractDocument(bad, [syntheticProfile], bankStatement, undefined, undefined, [{ ...fix, state: "trusted" }]);
    if (trusted.outcome !== "read") throw new Error(trusted.outcome);
    expect(trusted.statuses.get(`row:${n}:debit`)!.status).toBe("verified");
  });
});
