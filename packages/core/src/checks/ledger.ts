import { formatPaise, moneyEqual } from "../types/money.js";
import { cellRef, fieldRef, type ExtractedDocument, type Row } from "../document.js";
import type { CheckFn, CheckResult } from "./types.js";

/** Generic checks for the `ledger` pattern: header fields plus dated movements that must add up. */

const num = (row: Row | undefined, col: string): number | null => {
  const v = row?.[col]?.value;
  return typeof v === "number" ? v : null;
};
const str = (row: Row | undefined, col: string): string | null => {
  const v = row?.[col]?.value;
  return typeof v === "string" ? v : null;
};
const fieldNum = (doc: ExtractedDocument, name: string): number | null => {
  const v = doc.fields[name]?.value;
  return typeof v === "number" ? v : null;
};
const fieldStr = (doc: ExtractedDocument, name: string): string | null => {
  const v = doc.fields[name]?.value;
  return typeof v === "string" ? v : null;
};

/** Movement of one row in signed paise: credit minus debit. */
function movement(row: Row): number {
  return (num(row, "credit") ?? 0) - (num(row, "debit") ?? 0);
}

/**
 * Running balance, row by row: previous balance + credit − debit = this balance.
 * Each row is judged on its own pair, so a failure pins the exact row and later rows still verify.
 */
export const balanceChain: CheckFn = (doc, _def, settings) => {
  const id = "ledger.balance_chain";
  if (doc.rows.length === 0) return [{ checkId: id, outcome: "not_applicable", covers: [], proves: false, message: "no rows" }];
  if (doc.rows.every((r) => num(r, "balance") === null)) {
    return [{ checkId: id, outcome: "not_applicable", covers: [], proves: false, message: "no running balance column" }];
  }

  const results: CheckResult[] = [];
  doc.rows.forEach((row, i) => {
    const prevRef = i === 0 ? fieldRef("opening_balance") : cellRef(i - 1, "balance");
    const prev = i === 0 ? fieldNum(doc, "opening_balance") : num(doc.rows[i - 1], "balance");
    const bal = num(row, "balance");
    const covers = [prevRef, cellRef(i, "debit"), cellRef(i, "credit"), cellRef(i, "balance")];
    if (prev === null || bal === null) {
      results.push({ checkId: id, outcome: "could_not_run", covers, proves: false, location: { row: i },
        message: prev === null ? "previous balance missing" : "balance missing on this row" });
      return;
    }
    const expected = prev + movement(row);
    if (moneyEqual(expected, bal, settings.tolerancePaise)) {
      results.push({ checkId: id, outcome: "passed", covers, proves: true, location: { row: i } });
    } else {
      results.push({ checkId: id, outcome: "failed", covers, proves: false, location: { row: i },
        message: `balance chain breaks here: expected ${formatPaise(expected)}, read ${formatPaise(bal)}` });
    }
  });
  return results;
};

/** Opening balance + credits − debits = closing balance. */
export const openingPlusMovesEqualsClosing: CheckFn = (doc, _def, settings) => {
  const id = "ledger.opening_plus_moves_equals_closing";
  const opening = fieldNum(doc, "opening_balance");
  const closing = fieldNum(doc, "closing_balance");
  // With a running balance the chain judges each row; this check then speaks only for the two
  // header balances, so one misread row does not flag every movement on the page.
  const hasBalance = doc.rows.some((r) => num(r, "balance") !== null);
  const covers = [fieldRef("opening_balance"), fieldRef("closing_balance")];
  const moves: string[] = [];
  doc.rows.forEach((_r, i) => moves.push(cellRef(i, "debit"), cellRef(i, "credit")));
  if (opening === null || closing === null) {
    return [{ checkId: id, outcome: "could_not_run", covers, proves: false, message: "opening or closing balance missing" }];
  }
  const expected = opening + doc.rows.reduce((s, r) => s + movement(r), 0);
  if (moneyEqual(expected, closing, settings.tolerancePaise)) {
    const passed: CheckResult[] = [{ checkId: id, outcome: "passed", covers, proves: true }];
    if (!hasBalance) passed.push({ checkId: id, outcome: "passed", covers: moves, proves: false, weak: true,
      message: "totals agree, but no running balance proves each row" });
    return passed;
  }
  return [{ checkId: id, outcome: "failed", covers: hasBalance ? covers : [...covers, ...moves], proves: false,
    location: { field: "closing_balance" },
    message: `opening plus movements is ${formatPaise(expected)}, closing reads ${formatPaise(closing)}` }];
};

/** Every row date is inside the statement period. */
export const datesWithinPeriod: CheckFn = (doc) => {
  const id = "ledger.dates_within_period";
  const from = fieldStr(doc, "period_from");
  const to = fieldStr(doc, "period_to");
  if (!from || !to) return [{ checkId: id, outcome: "could_not_run", covers: [], proves: false, message: "period missing" }];
  return doc.rows.map((row, i): CheckResult => {
    const d = str(row, "date");
    const covers = [cellRef(i, "date")];
    if (!d) return { checkId: id, outcome: "could_not_run", covers, proves: false, location: { row: i }, message: "date missing" };
    const ok = d >= from && d <= to;
    return ok
      ? { checkId: id, outcome: "passed", covers, proves: false, location: { row: i } }
      : { checkId: id, outcome: "failed", covers, proves: false, location: { row: i },
          message: `date ${d} is outside the period ${from} to ${to}` };
  });
};

/**
 * Row dates never go backwards. Statements are either oldest-first or newest-first; the direction
 * is taken from the first and last dated rows.
 */
export const datesInOrder: CheckFn = (doc) => {
  const id = "ledger.dates_in_order";
  const dated = doc.rows.map((r, i) => ({ i, d: str(r, "date") })).filter((x): x is { i: number; d: string } => !!x.d);
  if (dated.length < 2) return [{ checkId: id, outcome: "not_applicable", covers: [], proves: false }];
  const descending = dated[0]!.d > dated[dated.length - 1]!.d;
  const results: CheckResult[] = [];
  for (let k = 1; k < dated.length; k++) {
    const a = dated[k - 1]!, b = dated[k]!;
    const ok = descending ? b.d <= a.d : b.d >= a.d;
    const covers = [cellRef(a.i, "date"), cellRef(b.i, "date")];
    results.push(ok
      ? { checkId: id, outcome: "passed", covers, proves: false, location: { row: b.i } }
      : { checkId: id, outcome: "failed", covers, proves: false, location: { row: b.i },
          message: `date ${b.d} is out of order after ${a.d}` });
  }
  return results;
};

/**
 * No two rows are identical on date, narration, amounts and balance. With a running balance two
 * genuine identical movements still differ in balance, so an exact repeat is almost always a misread.
 */
export const noDuplicateRows: CheckFn = (doc) => {
  const id = "ledger.no_duplicate_rows";
  const seen = new Map<string, number>();
  const results: CheckResult[] = [];
  doc.rows.forEach((row, i) => {
    const key = ["date", "narration", "debit", "credit", "balance"].map((c) => String(row[c]?.value ?? "")).join("|");
    const first = seen.get(key);
    const covers = [cellRef(i, "date"), cellRef(i, "narration")];
    if (first !== undefined && num(row, "balance") !== null) {
      results.push({ checkId: id, outcome: "failed", covers, proves: false, location: { row: i },
        message: `row repeats row ${first + 1}` });
    } else {
      seen.set(key, i);
      results.push({ checkId: id, outcome: "passed", covers, proves: false, location: { row: i } });
    }
  });
  return results.length ? results : [{ checkId: id, outcome: "not_applicable", covers: [], proves: false }];
};

export const LEDGER_CHECKS: Record<string, CheckFn> = {
  "ledger.balance_chain": balanceChain,
  "ledger.opening_plus_moves_equals_closing": openingPlusMovesEqualsClosing,
  "ledger.dates_within_period": datesWithinPeriod,
  "ledger.dates_in_order": datesInOrder,
  "ledger.no_duplicate_rows": noDuplicateRows,
};
