import { runChecks } from "./checks/runner.js";
import { DEFAULT_CHECK_SETTINGS, type CheckResult, type CheckSettings } from "./checks/types.js";
import type { DocumentTypeDefinition } from "./definition.js";
import { cellRef, fieldRef, getValue, type ExtractedDocument, type ExtractedValue, type Row } from "./document.js";
import { linesOf, type DocumentModel } from "./model.js";
import { formatPaise, parseMoney, signedPaise } from "./types/money.js";
import { parseDate } from "./types/date.js";

/**
 * Repair suggestions (step 10). For a failed arithmetic check, code looks for a single
 * explanation: debit and credit swapped on a row, a commonly misread digit, or a row the reader
 * missed. A candidate counts only if it makes at least one failed check pass and breaks nothing
 * that passed. It is suggested only when it is the one best explanation for a failure; when two
 * different fixes explain the same failure equally well, nothing is suggested, because guessing
 * between them is the reviewer's job. A suggestion is never applied silently.
 */

export type RepairKind = "swapped_dr_cr" | "misread_digit" | "missed_row";

export interface RepairChange {
  ref: string;
  before: { raw: string | null; value: unknown };
  /** After the repair; grounding is where it is on the page (none for a digit the page prints differently). */
  after: { raw: string | null; value: unknown; grounding: string[] };
}

export interface RepairSuggestion {
  kind: RepairKind;
  /** The failed check results this repair makes pass, e.g. "ledger.balance_chain@row:4". */
  fixes: string[];
  explanation: string;
  /** Value changes (swapped or misread values). */
  changes: RepairChange[];
  /** For a missed row: where it goes and what it holds, grounded in the line it was found on. */
  insertRow?: { at: number; row: Row; lineId: string; page: number };
}

/** Digits OCR and old print confuse. 8/3 and 1/7 are the classic pairs; 0/8, 5/6 and 6/8 follow. */
export const CONFUSABLE: Record<string, string[]> = {
  "0": ["8"], "1": ["7"], "3": ["8"], "5": ["6"], "6": ["5", "8"], "7": ["1"], "8": ["3", "0", "6"],
};

/** Checks repairs try to fix: the ones that are arithmetic and pin a value. */
const ARITHMETIC = new Set(["ledger.balance_chain", "ledger.opening_plus_moves_equals_closing"]);

const key = (r: CheckResult) => `${r.checkId}@${r.location?.row != null ? `row:${r.location.row}` : r.location?.field ?? "doc"}`;

/** Failed results, by key, ignoring grounding (a repaired raw is no longer the page's text). */
function failures(doc: ExtractedDocument, def: DocumentTypeDefinition, settings: CheckSettings) {
  return new Set(runChecks(doc, def, settings).filter((r) => r.outcome === "failed").map(key));
}

const clone = (doc: ExtractedDocument): ExtractedDocument => structuredClone(doc);

function setValue(doc: ExtractedDocument, ref: string, v: ExtractedValue | undefined) {
  const [kind, a, b] = ref.split(":");
  if (kind === "field") {
    if (v) doc.fields[a!] = v; else delete doc.fields[a!];
  } else if (kind === "row") {
    const row = doc.rows[Number(a)]!;
    if (v) row[b!] = v; else delete row[b!];
  }
}

interface Candidate {
  id: string;
  kind: RepairKind;
  explanation: string;
  changes: RepairChange[];
  insertRow?: RepairSuggestion["insertRow"];
  apply: (doc: ExtractedDocument) => void;
}

/** The money a raw text reads as, signed for balances and absolute for movements. */
function moneyOf(raw: string, absolute: boolean): number | null {
  const p = parseMoney(raw);
  return p.ok ? (absolute ? p.paise : signedPaise(p)) : null;
}

function digitCandidates(doc: ExtractedDocument, ref: string): Candidate[] {
  const v = getValue(doc, ref);
  if (!v?.raw || typeof v.value !== "number") return [];
  const col = ref.split(":").at(-1)!;
  const absolute = col === "debit" || col === "credit";
  const out: Candidate[] = [];
  [...v.raw].forEach((ch, i) => {
    for (const to of CONFUSABLE[ch] ?? []) {
      const raw = v.raw!.slice(0, i) + to + v.raw!.slice(i + 1);
      const value = moneyOf(raw, absolute);
      if (value === null) continue;
      out.push({
        id: `digit:${ref}:${i}:${to}`,
        kind: "misread_digit",
        explanation: `${ref} may read ${raw}, not ${v.raw} (a ${ch} misread for a ${to})`,
        changes: [{ ref, before: { raw: v.raw ?? null, value: v.value }, after: { raw, value, grounding: [] } }],
        apply: (d) => setValue(d, ref, { ...getValue(d, ref)!, raw, value, grounding: [], flags: [] }),
      });
    }
  });
  return out;
}

function swapCandidate(doc: ExtractedDocument, row: number): Candidate | null {
  const dr = doc.rows[row]?.debit;
  const cr = doc.rows[row]?.credit;
  if (!dr?.value && !cr?.value) return null;
  const drRef = cellRef(row, "debit");
  const crRef = cellRef(row, "credit");
  const show = (v?: ExtractedValue) => ({ raw: v?.raw ?? null, value: v?.value ?? null, grounding: v?.grounding ?? [] });
  return {
    id: `swap:${row}`,
    kind: "swapped_dr_cr",
    explanation: `row ${row + 1}: the amount may be a ${dr?.value ? "credit" : "debit"}, not a ${dr?.value ? "debit" : "credit"} (debit and credit swapped)`,
    changes: [{ ref: drRef, before: show(dr), after: show(cr) }, { ref: crRef, before: show(cr), after: show(dr) }],
    apply: (d) => {
      const r = d.rows[row]!;
      const a = r.debit, b = r.credit;
      setValue(d, drRef, b);
      setValue(d, crRef, a);
    },
  };
}

/**
 * A missed row between row at-1 and row at: a line on the page that nothing was read from, with a
 * date, an amount equal to the gap in the chain, and a balance equal to where the chain should be.
 */
function missedRowCandidates(doc: ExtractedDocument, model: DocumentModel, at: number): Candidate[] {
  const bal = (i: number) => (i < 0 ? doc.fields.opening_balance?.value : doc.rows[i]?.balance?.value);
  const prev = bal(at - 1);
  const cur = doc.rows[at];
  if (typeof prev !== "number" || typeof cur?.balance?.value !== "number") return [];
  const curMove = (Number(cur.credit?.value ?? 0) || 0) - (Number(cur.debit?.value ?? 0) || 0);
  const gap = cur.balance.value - curMove - prev; // the missed row's movement
  if (gap === 0) return [];
  const missedBalance = prev + gap;

  const used = new Set<string>();
  for (const r of doc.rows) for (const v of Object.values(r)) v.grounding.forEach((g) => used.add(g));
  for (const v of Object.values(doc.fields)) v.grounding.forEach((g) => used.add(g));

  const out: Candidate[] = [];
  for (const line of linesOf(model)) {
    if (line.tokens.some((t) => used.has(t.id))) continue;
    const date = line.tokens.find((t) => parseDate(t.text).ok);
    const amount = line.tokens.find((t) => moneyOf(t.text, true) === Math.abs(gap));
    const balance = line.tokens.find((t) => t !== amount && moneyOf(t.text, false) === missedBalance);
    if (!date || !amount || !balance) continue;
    const narration = line.tokens.filter((t) => t !== date && t !== amount && t !== balance);
    const cell = (raw: string, value: unknown, ids: string[]): ExtractedValue => ({ raw, value, grounding: ids, page: line.page });
    const row: Row = {
      date: cell(date.text, (parseDate(date.text) as { iso: string }).iso, [date.id]),
      [gap < 0 ? "debit" : "credit"]: cell(amount.text, Math.abs(gap), [amount.id]),
      balance: cell(balance.text, missedBalance, [balance.id]),
    };
    if (narration.length) row.narration = cell(narration.map((t) => t.text).join(" "), narration.map((t) => t.text).join(" "), narration.map((t) => t.id));
    out.push({
      id: `missed:${at}:${line.id}`,
      kind: "missed_row",
      explanation: `a row was missed before row ${at + 1}: line ${line.id} reads ${date.text}, ${gap < 0 ? "debit" : "credit"} ${formatPaise(Math.abs(gap))}, balance ${formatPaise(missedBalance)}`,
      changes: [],
      insertRow: { at, row, lineId: line.id, page: line.page },
      apply: (d) => { d.rows.splice(at, 0, structuredClone(row)); },
    });
  }
  return out;
}

export function suggestRepairs(
  doc: ExtractedDocument,
  def: DocumentTypeDefinition,
  opts: { model?: DocumentModel; settings?: CheckSettings } = {},
): RepairSuggestion[] {
  const settings = opts.settings ?? DEFAULT_CHECK_SETTINGS;
  const results = runChecks(doc, def, settings);
  const failed = results.filter((r) => r.outcome === "failed" && ARITHMETIC.has(r.checkId));
  if (!failed.length) return [];
  const before = failures(doc, def, settings);

  // Candidates around each failure, each tried once.
  const candidates = new Map<string, Candidate>();
  const add = (c: Candidate | null) => { if (c && !candidates.has(c.id)) candidates.set(c.id, c); };
  for (const f of failed) {
    if (f.checkId === "ledger.balance_chain" && f.location?.row != null) {
      const i = f.location.row;
      add(swapCandidate(doc, i));
      for (const ref of [cellRef(i, "debit"), cellRef(i, "credit"), cellRef(i, "balance"),
                         i === 0 ? fieldRef("opening_balance") : cellRef(i - 1, "balance")]) {
        digitCandidates(doc, ref).forEach(add);
      }
      if (opts.model) missedRowCandidates(doc, opts.model, i).forEach(add);
    } else {
      for (const ref of [fieldRef("opening_balance"), fieldRef("closing_balance")]) digitCandidates(doc, ref).forEach(add);
    }
  }

  // Keep candidates that fix something and break nothing.
  const scored: { c: Candidate; fixed: string[] }[] = [];
  for (const c of candidates.values()) {
    const trial = clone(doc);
    c.apply(trial);
    const after = failures(trial, def, settings);
    // A missed row shifts every row after it, so compare checks by what they are, not by row number.
    // A failure on the inserted row itself is new, so it rejects the candidate.
    const shift = (k: string) => {
      if (!c.insertRow) return k;
      const m = /^(.*)@row:(\d+)$/.exec(k);
      if (!m) return k;
      const n = Number(m[2]);
      return n === c.insertRow.at ? `${m[1]}@inserted` : n > c.insertRow.at ? `${m[1]}@row:${n - 1}` : k;
    };
    const afterKeys = new Set([...after].map(shift));
    if ([...afterKeys].some((k) => !before.has(k))) continue;
    const fixed = [...before].filter((k) => !afterKeys.has(k) && failed.some((f) => key(f) === k));
    if (fixed.length) scored.push({ c, fixed });
  }

  // For each failure, the best explanation: the candidates that fix the most. Suggest it only if it is the only one.
  const chosen = new Map<string, { c: Candidate; fixed: string[] }>();
  for (const f of failed.map(key)) {
    const covering = scored.filter((s) => s.fixed.includes(f));
    if (!covering.length) continue;
    const top = Math.max(...covering.map((s) => s.fixed.length));
    const best = covering.filter((s) => s.fixed.length === top);
    if (best.length === 1) chosen.set(best[0]!.c.id, best[0]!);
  }
  return [...chosen.values()].map(({ c, fixed }) => ({
    kind: c.kind, fixes: fixed, explanation: c.explanation, changes: c.changes,
    ...(c.insertRow ? { insertRow: c.insertRow } : {}),
  }));
}
