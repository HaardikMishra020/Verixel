import type { DocumentTypeDefinition, ValueType } from "../definition.js";
import type { ExtractedDocument, ExtractedValue, Row } from "../document.js";
import { linesOf, type DocumentModel, type Line, type Token } from "../model.js";
import { parseDate } from "../types/date.js";
import { readTyped } from "../types/read.js";
import type { LayoutProfile } from "./schema.js";
import { foldLabel, normLabel } from "./text.js";
import { patternOf } from "../patterns/index.js";

/** An amount as printed in a money column: 1,23,456.78 or 2,416.00 (optionally signed or Dr/Cr-suffixed). */
const AMOUNT = /^[-+(]?\d{1,3}(?:,\d{2,3})*\.\d{2}\)?(?:\s*(?:Dr|Cr|DR|CR))?$/;

/**
 * Code reads every value it can. Given a document model and a layout profile, the reader finds the
 * header fields and the transactions table, joins multi-line narrations, carries the table across
 * page breaks, drops repeated headers and skipped lines, and parses values by their types.
 * Every value keeps the element IDs it came from.
 */

export interface ProfileReadResult {
  doc: ExtractedDocument;
  /** Things a person may want to know: lines ignored, pages with no table, unreadable text. */
  notes: string[];
  /** Fingerprint of the table header as seen on the first page that has one. */
  fingerprint: string | null;
}

// ── Label matching ──────────────────────────────────────────────────────────

export { normLabel } from "./text.js";

/** Find a (possibly multi-word) label as a run of whole tokens. Returns the token span. */
export function findLabel(tokens: Token[], label: string, from = 0): [number, number] | null {
  const target = foldLabel(label);
  if (!target) return null;
  for (let i = from; i < tokens.length; i++) {
    let acc = "";
    for (let j = i; j < tokens.length; j++) {
      acc = foldLabel(`${acc} ${tokens[j]!.text}`);
      if (acc === target) return [i, j];
      if (!acc || !target.startsWith(acc)) break;
    }
  }
  return null;
}

// ── Table header and column positions ───────────────────────────────────────

interface ColumnPos {
  name: string;
  x0?: number;
  x1?: number;
  col?: number;
  /** Token span of the label on the header line. */
  span: [number, number];
}

interface HeaderHit {
  columns: ColumnPos[];
  line: Line;
}

export function findTableHeader(line: Line, profile: LayoutProfile): HeaderHit | null {
  const columns: ColumnPos[] = [];
  for (const [name, c] of Object.entries(profile.table.columns)) {
    for (const label of c.labels) {
      const span = findLabel(line.tokens, label);
      if (!span) continue;
      const first = line.tokens[span[0]]!, last = line.tokens[span[1]]!;
      columns.push({ name, span, x0: first.x0, x1: last.x1, col: first.col });
      break;
    }
  }
  const found = new Set(columns.map((c) => c.name));
  if (!profile.table.headerRequires.every((n) => found.has(n))) return null;
  return { columns, line };
}

function columnType(name: string, def: DocumentTypeDefinition): ValueType {
  if (name === "amount") return "money";
  if (name === "type") return "text";
  return def.table?.columns[name]?.type ?? "text";
}

const MONEYISH = /^[(\-−+₹]?(?:rs\.?|inr)?[\d,]*\.?\d+[)\-]?$|^(?:dr|cr)\.?$|^\(?(?:dr|cr)\)?$/i;
const looksLike = (type: ValueType, text: string) =>
  type === "money" ? MONEYISH.test(text) : type === "date" ? /\d/.test(text) || /^[a-z]{3,9}\.?,?$/i.test(text) : true;

/** Assign each token of a line to a column. */
function assign(line: Line, columns: ColumnPos[], def: DocumentTypeDefinition): Map<string, Token[]> {
  const out = new Map<string, Token[]>();
  const push = (name: string, t: Token) => out.set(name, [...(out.get(name) ?? []), t]);

  if (line.tokens.some((t) => t.col !== undefined)) {
    for (const t of line.tokens) {
      const c = columns.find((c) => c.col === t.col);
      if (c) push(c.name, t);
    }
    return out;
  }

  const sorted = [...columns].filter((c) => c.x0 !== undefined && c.x1 !== undefined).sort((a, b) => a.x0! - b.x0!);
  if (!sorted.length) return out;
  const bounds = sorted.slice(0, -1).map((c, k) => (c.x1! + sorted[k + 1]!.x0!) / 2);
  const isText = (c: ColumnPos) => columnType(c.name, def) === "text";
  const textOnLeft = (k: number) => {
    for (let m = k - 1; m >= 0; m--) if (isText(sorted[m]!)) return sorted[m]!;
    return null;
  };
  for (const t of line.tokens) {
    if (t.x0 === undefined || t.x1 === undefined) continue;
    // 1. A token under a header (overlapping its label, give or take 5pt) belongs to it. Amounts
    //    are right- or left-aligned under their headers, so they always overlap.
    let best: ColumnPos | null = null;
    let bestOverlap = 0;
    for (const c of sorted) {
      const overlap = Math.min(t.x1, c.x1! + 5) - Math.max(t.x0, c.x0! - 5);
      if (overlap > bestOverlap) { best = c; bestOverlap = overlap; }
    }
    let target: ColumnPos;
    if (best) {
      target = best;
    } else {
      // 2. Otherwise the band between header midpoints decides, but only text columns take
      //    tokens that are not under their header: a wide narration spills right.
      const centre = (t.x0 + t.x1) / 2;
      let k = bounds.findIndex((b) => centre < b);
      if (k === -1) k = sorted.length - 1;
      target = isText(sorted[k]!) ? sorted[k]! : textOnLeft(k) ?? sorted[k]!;
    }
    // 3. A token that does not look like its column's type belongs to the text column on its left.
    if (!looksLike(columnType(target.name, def), t.text)) {
      const k = sorted.indexOf(target);
      target = textOnLeft(k) ?? target;
    }
    push(target.name, t);
  }
  return out;
}

// ── Values ──────────────────────────────────────────────────────────────────

function joined(tokens: Token[] | undefined) {
  return { raw: (tokens ?? []).map((t) => t.text).join(" "), grounding: [...new Set((tokens ?? []).map((t) => t.id))] }; // a cell's words share its id
}

function typedValue(type: ValueType, tokens: Token[] | undefined, page: number, opts: { absolute?: boolean } = {}): ExtractedValue {
  const { raw, grounding } = joined(tokens);
  if (!raw) return { value: null, grounding: [], page };
  const r = readTyped(type, raw, opts);
  return r.ok
    ? { raw, value: r.value, grounding, page }
    : { raw, value: null, grounding, page, flags: ["unreadable"] };
}

/** Header field: tokens after the label on the same line, read by type. */
function readHeaderField(
  name: string,
  spec: LayoutProfile["header"][string],
  type: ValueType,
  lines: Line[],
): ExtractedValue | null {
  const hits: { line: Line; after: Token[] }[] = [];
  for (const line of lines) {
    for (const label of spec.labels) {
      const span = findLabel(line.tokens, label);
      if (!span) continue;
      let after = line.tokens.slice(span[1] + 1);
      while (after.length && /^[:\-–=]+$/.test(after[0]!.text)) after = after.slice(1);
      if (after.length && after[0]!.text.startsWith(":")) after = [{ ...after[0]!, text: after[0]!.text.slice(1) }, ...after.slice(1)];
      if (after.length) hits.push({ line, after });
      break;
    }
  }
  if (!hits.length) return null;
  const hit = spec.occurrence === "last" ? hits[hits.length - 1]! : hits[0]!;
  let tokens = hit.after;

  if (spec.part !== undefined) {
    const parts: Token[][] = [[]];
    for (const t of tokens) {
      if (/^(to|-|–|—)$/i.test(t.text)) parts.push([]);
      else parts[parts.length - 1]!.push(t);
    }
    tokens = parts[spec.part] ?? [];
  }
  if (!tokens.length) return null;

  if (type === "string" || type === "text") {
    // Sheets: the next cell. PDFs: words up to the first wide gap.
    if (tokens[0]!.col !== undefined) tokens = tokens.filter((t) => t.col === tokens[0]!.col);
    else {
      const run = [tokens[0]!];
      for (const t of tokens.slice(1)) {
        const prev = run[run.length - 1]!;
        if (t.x0 !== undefined && prev.x1 !== undefined && t.x0 - prev.x1 > 15) break;
        run.push(t);
      }
      tokens = run;
    }
    return typedValue(type, tokens, hit.line.page);
  }

  // Typed fields: the longest prefix of up to four tokens that reads as the type.
  for (let k = Math.min(4, tokens.length); k >= 1; k--) {
    const v = typedValue(type, tokens.slice(0, k), hit.line.page);
    if (v.value !== null) return v;
  }
  return { ...typedValue(type, tokens.slice(0, 1), hit.line.page), value: null, flags: ["unreadable"] };
}

// ── Fingerprint ─────────────────────────────────────────────────────────────

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * The layout's fingerprint: the issuer plus the header labels in order and their rough positions
 * (twentieths of the page width for PDFs, column numbers for sheets).
 */
export function fingerprintHeader(issuer: string, hit: HeaderHit, pageWidth?: number | null): string {
  const parts = [...hit.columns]
    .sort((a, b) => (a.x0 ?? a.col ?? 0) - (b.x0 ?? b.col ?? 0))
    .map((c) => {
      const label = normLabel(hit.line.tokens.slice(c.span[0], c.span[1] + 1).map((t) => t.text).join(" "));
      const pos = c.col !== undefined ? `c${c.col}` : pageWidth ? `x${Math.round(((c.x0 ?? 0) / pageWidth) * 20)}` : "";
      return `${label}@${pos}`;
    });
  return `${normLabel(issuer).replace(/ /g, "_")}:${fnv1a(parts.join("|"))}`;
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** Whether a row-start cell begins a row: a date, a number (a serial), or any text. */
function startsRow(type: ValueType, raw: string): boolean {
  if (type === "date") return parseDate(raw).ok;
  if (type === "number") return /^\d+\.?$/.test(raw.trim());
  return raw.trim().length > 0;
}

function matches(re: string | undefined, text: string): boolean {
  return !!re && new RegExp(re, "i").test(text);
}

export function readWithProfile(model: DocumentModel, profile: LayoutProfile, def: DocumentTypeDefinition): ProfileReadResult {
  const notes: string[] = [];
  const lines = linesOf(model);
  const t = profile.table;

  // Header fields
  const fields: Record<string, ExtractedValue> = {};
  for (const [name, f] of Object.entries(def.fields)) {
    const spec = profile.header[name];
    const v = spec ? readHeaderField(name, spec, f.type, lines) : null;
    fields[name] = v ?? { value: null, grounding: [] };
    if (spec && !v) notes.push(`header field ${name}: label not found`);
  }
  // Two fields read from the same place mean the reader confused them: "first GSTIN" and "last
  // GSTIN" are the same one when OCR missed the other label. Neither may be verified then, even if
  // the value passes its own checks. Parts of one value ("A to B" in one cell) are meant to share.
  const byPlace = new Map<string, string[]>();
  for (const [name, v] of Object.entries(fields)) {
    if (v.value === null || !v.grounding.length || profile.header[name]?.part !== undefined) continue;
    const key = [...v.grounding].sort().join(" ");
    byPlace.set(key, [...(byPlace.get(key) ?? []), name]);
  }
  for (const names of byPlace.values()) {
    if (names.length < 2) continue;
    for (const n of names) fields[n]!.flags = [...(fields[n]!.flags ?? []), "same_place"];
    notes.push(`header fields ${names.join(" and ")} were read from the same place on the page`);
  }

  // Table
  type Draft = { page: number; cells: Map<string, Token[]> };
  const drafts: Draft[] = [];
  let columns: ColumnPos[] | null = null;
  let fingerprint: string | null = null;
  let inTable = false;
  let rowsOnThisPage = 0;
  let currentPage = -1;
  let pausedPage = -1;

  for (const line of lines) {
    if (line.page !== currentPage) {
      currentPage = line.page;
      rowsOnThisPage = 0;
      // A table carries over a page break until it ends; a new header on the page resets columns.
    }
    const header = findTableHeader(line, profile);
    if (header) {
      columns = header.columns;
      inTable = true;
      if (!fingerprint) {
        const width = model.pages.find((p) => p.number === line.page)?.width;
        fingerprint = fingerprintHeader(profile.issuer, header, width);
      }
      continue; // repeated headers are dropped
    }
    if (!inTable || !columns) continue;
    if (t.end.some((m) => matches(m.lineMatches, line.text))) { inTable = false; continue; }

    const cells = assign(line, columns, def);
    const narration = joined(cells.get(t.continuationColumn)).raw;
    if (t.skip.some((m) => matches(m.lineMatches, line.text) || matches(m.narrationMatches, narration))) continue;

    // A new row starts when the row-start column reads as its type (a date, a serial number).
    const startRaw = joined(cells.get(t.rowStartColumn)).raw;
    if (startRaw && startsRow(columnType(t.rowStartColumn, def), startRaw)) {
      drafts.push({ page: line.page, cells });
      rowsOnThisPage++;
      continue;
    }
    const current = drafts[drafts.length - 1];
    if (pausedPage === line.page) {
      if (line.text.trim()) notes.push(`line ${line.id} ignored after the table stopped: "${line.text.slice(0, 60)}"`);
      continue;
    }
    // A wrapped narration never carries an amount. A dateless line with one is a total, a summary
    // or a footer: the table stops on this page instead of gluing it onto the last row.
    if (line.tokens.some((tok) => AMOUNT.test(tok.text.trim()))) {
      pausedPage = line.page;
      notes.push(`line ${line.id}: has an amount but no date, so the table stops on this page: "${line.text.slice(0, 60)}"`);
      continue;
    }
    // On a carried-over page, text above the first row is page furniture, not a continuation.
    if (t.continuation === "append_narration" && current && (rowsOnThisPage > 0 || current.page === line.page)) {
      for (const [name, toks] of cells) {
        if (name === t.continuationColumn) current.cells.set(name, [...(current.cells.get(name) ?? []), ...toks]);
        else if (!current.cells.get(name)?.length) current.cells.set(name, toks);
        else notes.push(`line ${line.id}: ${name} text ignored on a continuation line`);
      }
    } else if (line.text.trim()) {
      notes.push(`line ${line.id} ignored: "${line.text.slice(0, 60)}"`);
    }
  }
  if (!fingerprint) notes.push("no table header found for this profile");

  // Typed rows: the pattern decides how cells become values (ledger: debit and credit styles).
  const pattern = patternOf(def.pattern);
  const rows: Row[] = drafts.map((d) => {
    const typed = (type: ValueType, tokens: Token[] | undefined, opts: { absolute?: boolean } = {}) => typedValue(type, tokens, d.page, opts);
    const row: Row = pattern.typeRow
      ? pattern.typeRow({ cell: (n) => d.cells.get(n), typed, profile, def, page: d.page })
      : Object.fromEntries(Object.entries(def.table?.columns ?? {}).map(([name, col]) => [name, typed(col.type, d.cells.get(name))]));
    for (const [name, v] of Object.entries(row)) {
      if (v.flags?.includes("unreadable")) notes.push(`page ${d.page}: ${name} "${v.raw}" could not be read`);
    }
    return row;
  });

  return {
    doc: {
      documentType: def.name,
      version: def.version,
      fields,
      rows,
      profileState: profile.state === "trusted" ? "trusted" : "candidate",
    },
    notes,
    fingerprint,
  };
}
