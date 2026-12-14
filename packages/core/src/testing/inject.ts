import type { DocumentModel, Element } from "../model.js";
import { headerRight } from "./synthetic.js";

/**
 * Deliberate errors injected into a document model, the way real ones arrive: a misread digit in
 * the text, an amount in the wrong column, a lost row, a repeated row. The phase 1 exit test reads
 * the damaged model and requires every error to be flagged as anything but Verified.
 */

export type Injection =
  | { kind: "misread_digit"; target: "debit" | "credit" | "balance" | "opening_balance"; nth: number }
  | { kind: "swap_columns"; nth: number }
  | { kind: "drop_row"; nth: number }
  | { kind: "duplicate_row"; nth: number };

const MISREAD: Record<string, string> = { "8": "3", "3": "8", "1": "7", "7": "1", "5": "6", "6": "5", "0": "8" };

const clone = (m: DocumentModel): DocumentModel => structuredClone(m);
const isAmount = (s: string) => /^\d{1,3}(,\d{2,3})*\.\d{2}$/.test(s);
const isDate = (s: string) => /^\d{2}\/\d{2}\/\d{4}$/.test(s);

/** Lines that start a transaction row: their first word is a date. */
function rowLines(m: DocumentModel) {
  const out: { page: number; line: Element; words: Element[] }[] = [];
  for (const p of m.pages) {
    const byId = new Map(p.elements.map((e) => [e.id, e]));
    for (const l of p.elements.filter((e) => e.kind === "line")) {
      const words = (l.children ?? []).map((id) => byId.get(id)!);
      if (words[0] && isDate(words[0].text)) out.push({ page: p.number, line: l, words });
    }
  }
  return out;
}

function columnOf(w: Element): "debit" | "credit" | "balance" | null {
  for (const c of ["debit", "credit", "balance"] as const) if (Math.abs((w.x1 ?? 0) - headerRight(c)) < 1) return c;
  return null;
}

function misread(text: string): string {
  // Change the last digit that has a common misreading, so the amount stays well-formed.
  for (let i = text.length - 1; i >= 0; i--) {
    const r = MISREAD[text[i]!];
    if (r) return text.slice(0, i) + r + text.slice(i + 1);
  }
  return text;
}

export function inject(model: DocumentModel, inj: Injection): { model: DocumentModel; description: string } {
  const m = clone(model);
  const rows = rowLines(m);
  if (inj.kind === "misread_digit" && inj.target === "opening_balance") {
    const p = m.pages[0]!;
    const line = p.elements.find((e) => e.kind === "line" && e.text.startsWith("Opening Balance"))!;
    const w = p.elements.find((e) => e.id === line.children![line.children!.length - 1])!;
    const before = w.text;
    w.text = misread(w.text);
    return { model: m, description: `opening balance ${before} read as ${w.text}` };
  }
  const row = rows[inj.nth % rows.length]!;
  switch (inj.kind) {
    case "misread_digit": {
      // Find the nth row that has the target column filled.
      const candidates = rows.filter((r) => r.words.some((w) => isAmount(w.text) && columnOf(w) === inj.target));
      const r = candidates[inj.nth % candidates.length]!;
      const w = r.words.find((w) => isAmount(w.text) && columnOf(w) === inj.target)!;
      const before = w.text;
      w.text = misread(w.text);
      return { model: m, description: `${inj.target} ${before} read as ${w.text} on ${r.line.id}` };
    }
    case "swap_columns": {
      const w = row.words.find((w) => columnOf(w) === "debit" || columnOf(w) === "credit")!;
      const from = columnOf(w)!;
      const to = from === "debit" ? "credit" : "debit";
      const shift = headerRight(to) - headerRight(from);
      w.x0! += shift; w.x1! += shift;
      return { model: m, description: `${from} ${w.text} read in the ${to} column on ${row.line.id}` };
    }
    case "drop_row": {
      const p = m.pages.find((p) => p.number === row.page)!;
      const gone = new Set([row.line.id, ...(row.line.children ?? [])]);
      p.elements = p.elements.filter((e) => !gone.has(e.id));
      return { model: m, description: `row ${row.line.id} lost` };
    }
    case "duplicate_row": {
      const p = m.pages.find((p) => p.number === row.page)!;
      const copies = row.words.map((w) => ({ ...w, id: `${w.id}d` }));
      const line = { ...row.line, id: `${row.line.id}d`, children: copies.map((c) => c.id) };
      const at = p.elements.indexOf(row.line) + 1;
      p.elements.splice(at, 0, ...copies, line);
      return { model: m, description: `row ${row.line.id} read twice` };
    }
  }
}
