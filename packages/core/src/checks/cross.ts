import { formatPaise, moneyEqual } from "../types/money.js";
import { cellRef, fieldRef, type ExtractedDocument, type Row } from "../document.js";
import type { CheckResult, CheckSettings } from "./types.js";

/**
 * Checks across statements of the same account (build plan 5.6), for the `ledger` pattern:
 * - continuity: the statement before closes where this one opens, and the one after opens where
 *   this one closes;
 * - gaps and overlaps between periods;
 * - the same transaction on two overlapping statements.
 * A broken link fails the balance on this side: either side may be the misread one, and the other
 * statement shows the same failure when it is checked. Gaps, overlaps and repeated transactions
 * are not wrong in themselves; they need a person ("attention").
 */

/** What a check across statements needs to know about another statement. */
export interface StatementFacts {
  documentId: string;
  name: string;
  approved: boolean;
  accountNumber: string;
  periodFrom: string;
  periodTo: string;
  opening: number | null;
  closing: number | null;
  transactions: { date: string; amount: number; narration: string }[];
}

const num = (row: Row | undefined, col: string): number | null => {
  const v = row?.[col]?.value;
  return typeof v === "number" ? v : null;
};
const str = (row: Row | undefined, col: string): string | null => {
  const v = row?.[col]?.value;
  return typeof v === "string" ? v : null;
};
const fieldStr = (doc: ExtractedDocument, name: string): string | null => {
  const v = doc.fields[name]?.value;
  return typeof v === "string" ? v : null;
};
const fieldNum = (doc: ExtractedDocument, name: string): number | null => {
  const v = doc.fields[name]?.value;
  return typeof v === "number" ? v : null;
};
/** Account numbers compare by their digits and letters only; masked digits never match. */
export const accountKey = (a: string) => a.replace(/[^0-9a-z]/gi, "").toUpperCase();
const normNarration = (s: string) => s.replace(/\s+/g, " ").trim().toUpperCase();
const movement = (row: Row) => (num(row, "credit") ?? 0) - (num(row, "debit") ?? 0);

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The facts of one read statement, or null if it lacks an account number or period. */
export function statementFacts(doc: ExtractedDocument, meta: { documentId: string; name: string; approved: boolean }): StatementFacts | null {
  const accountNumber = fieldStr(doc, "account_number");
  const periodFrom = fieldStr(doc, "period_from");
  const periodTo = fieldStr(doc, "period_to");
  if (!accountNumber || !periodFrom || !periodTo) return null;
  return {
    ...meta, accountNumber, periodFrom, periodTo,
    opening: fieldNum(doc, "opening_balance"), closing: fieldNum(doc, "closing_balance"),
    transactions: doc.rows.flatMap((r) => {
      const date = str(r, "date");
      return date ? [{ date, amount: movement(r), narration: normNarration(str(r, "narration") ?? "") }] : [];
    }),
  };
}

export function crossStatementChecks(doc: ExtractedDocument, others: StatementFacts[], settings: CheckSettings): CheckResult[] {
  const self = statementFacts(doc, { documentId: "self", name: "this statement", approved: false });
  if (!self || !others.length) return [];
  const same = others.filter((o) => accountKey(o.accountNumber) === accountKey(self.accountNumber) && !/X{2,}/i.test(o.accountNumber));
  if (!same.length) return [];
  const results: CheckResult[] = [];
  // Approved statements first: they are the better witness when two candidates exist.
  const byWitness = [...same].sort((a, b) => Number(b.approved) - Number(a.approved));
  const label = (o: StatementFacts) => `${o.name} (${o.periodFrom} to ${o.periodTo}${o.approved ? ", approved" : ""})`;

  // The statement just before: it ends the day before this one starts (or the same day).
  const before = byWitness.find((o) => o.periodTo === addDays(self.periodFrom, -1) || o.periodTo === self.periodFrom && o.periodFrom < self.periodFrom);
  if (before && before.closing !== null && self.opening !== null) {
    const ok = moneyEqual(before.closing, self.opening, settings.tolerancePaise);
    results.push({
      checkId: "ledger.continuity_previous", outcome: ok ? "passed" : "failed", covers: [fieldRef("opening_balance")], proves: false,
      message: ok ? undefined : `the statement before, ${label(before)}, closes at ${formatPaise(before.closing)}; this one opens at ${formatPaise(self.opening)}`,
    });
  }
  // The statement just after.
  const after = byWitness.find((o) => o.periodFrom === addDays(self.periodTo, 1) || o.periodFrom === self.periodTo && o.periodTo > self.periodTo);
  if (after && after.opening !== null && self.closing !== null) {
    const ok = moneyEqual(after.opening, self.closing, settings.tolerancePaise);
    results.push({
      checkId: "ledger.continuity_next", outcome: ok ? "passed" : "failed", covers: [fieldRef("closing_balance")], proves: false,
      message: ok ? undefined : `the statement after, ${label(after)}, opens at ${formatPaise(after.opening)}; this one closes at ${formatPaise(self.closing)}`,
    });
  }

  // A gap: the nearest earlier statement ends more than a day before this one starts.
  if (!before) {
    const earlier = same.filter((o) => o.periodTo < self.periodFrom).sort((a, b) => b.periodTo.localeCompare(a.periodTo))[0];
    if (earlier) {
      results.push({
        checkId: "ledger.period_gap", outcome: "attention", covers: [fieldRef("period_from")], proves: false,
        message: `no statement covers ${addDays(earlier.periodTo, 1)} to ${addDays(self.periodFrom, -1)}, between ${label(earlier)} and this one`,
      });
    }
  }

  // Overlaps, and transactions that are on both statements.
  for (const o of same) {
    if (o.periodFrom > self.periodTo || o.periodTo < self.periodFrom) continue;
    if (o === before || o === after) {
      // Sharing one boundary day is normal; only that day can hold the same transactions.
    } else {
      const from = o.periodFrom > self.periodFrom ? o.periodFrom : self.periodFrom;
      const to = o.periodTo < self.periodTo ? o.periodTo : self.periodTo;
      results.push({
        checkId: "ledger.period_overlap", outcome: "attention", covers: [fieldRef("period_from"), fieldRef("period_to")], proves: false,
        message: `overlaps ${label(o)} from ${from} to ${to}`,
      });
    }
    // Count matches so two identical transactions on one day pair up one for one.
    const pool = new Map<string, number>();
    for (const t of o.transactions) {
      const k = `${t.date}|${t.amount}|${t.narration}`;
      pool.set(k, (pool.get(k) ?? 0) + 1);
    }
    doc.rows.forEach((row, i) => {
      const date = str(row, "date");
      if (!date || date < o.periodFrom || date > o.periodTo) return;
      const k = `${date}|${movement(row)}|${normNarration(str(row, "narration") ?? "")}`;
      const left = pool.get(k) ?? 0;
      if (!left) return;
      pool.set(k, left - 1);
      results.push({
        checkId: "ledger.repeated_across_statements", outcome: "attention", proves: false, location: { row: i },
        covers: ["date", "narration", "debit", "credit"].filter((c) => row[c]).map((c) => cellRef(i, c)),
        message: `the same transaction is on ${label(o)}; count it once`,
      });
    });
  }
  return results;
}
