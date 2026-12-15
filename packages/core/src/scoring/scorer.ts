import type { ValueStatus } from "../checks/runner.js";

/**
 * The scorer compares Verixel's output with hand-made known answers. The test set decides
 * everything: phase exits, model and prompt changes, trusting learned items.
 */

export type Plain = string | number | null;

export interface KnownAnswer {
  id: string;
  file: string;
  issuer: string;
  fileKind: "pdf_text" | "pdf_scan" | "photo" | "xlsx" | "xls" | "gsheet" | "docx";
  documentType: string;
  heldOut?: boolean;
  fields: Record<string, Plain>;
  rows: Record<string, Plain>[];
}

export interface ScoredValue {
  value: Plain;
  status: ValueStatus;
}

export interface ExtractionOutput {
  id: string;
  fields: Record<string, ScoredValue>;
  rows: Record<string, ScoredValue>[];
}

export interface DocumentScore {
  id: string;
  issuer: string;
  fileKind: KnownAnswer["fileKind"];
  values: number;
  correct: number;
  wrong: number;
  /** Wrong values marked Verified. */
  silentErrors: number;
  /** Wrong values flagged as anything but Verified. */
  caughtErrors: number;
  rowsExpected: number;
  rowsFound: number;
  extraRows: number;
}

function norm(v: Plain | undefined): string {
  if (v === null || v === undefined || v === "") return "";
  return typeof v === "number" ? String(v) : v.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * The columns rows are aligned on: those the known answers hold as numbers or dates (a statement's
 * date and amounts, an invoice's line number and amounts). Text columns are left out, since a
 * misread narration should not unpair its row. Works for any document type.
 */
function keyColumns(expected: KnownAnswer["rows"]): string[] {
  const cols = new Set<string>();
  for (const r of expected) for (const [k, v] of Object.entries(r)) {
    if (typeof v === "number" || (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v))) cols.add(k);
  }
  return [...cols].sort();
}
const rowKey = (cols: string[]) => (r: Record<string, Plain | undefined>) => cols.map((c) => norm(r[c])).join("|");

/** Align rows by longest common subsequence on their key columns. */
function alignRows(expected: string[], actual: string[]): Array<[number, number]> {
  const n = expected.length, m = actual.length;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i]![j] = expected[i] === actual[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const pairs: Array<[number, number]> = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (expected[i] === actual[j]) { pairs.push([i, j]); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

/**
 * Rows whose key differs but sit between two aligned rows are paired by position, so a single
 * misread amount is scored as one wrong value rather than a missing row plus an invented one.
 */
function pairRows(expected: KnownAnswer["rows"], actual: ExtractionOutput["rows"]): Array<[number, number]> {
  const key = rowKey(keyColumns(expected));
  const exp = expected.map(key);
  const act = actual.map((r) => key(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.value]))));
  const anchors = alignRows(exp, act);
  const pairs: Array<[number, number]> = [];
  let pi = 0, pj = 0;
  for (const [ai, aj] of [...anchors, [expected.length, actual.length] as [number, number]]) {
    const gap = Math.min(ai - pi, aj - pj);
    for (let k = 0; k < gap; k++) pairs.push([pi + k, pj + k]);
    if (ai < expected.length) pairs.push([ai, aj]);
    pi = ai + 1; pj = aj + 1;
  }
  return pairs;
}

export function scoreDocument(known: KnownAnswer, out: ExtractionOutput): DocumentScore {
  const s: DocumentScore = {
    id: known.id, issuer: known.issuer, fileKind: known.fileKind,
    values: 0, correct: 0, wrong: 0, silentErrors: 0, caughtErrors: 0,
    rowsExpected: known.rows.length, rowsFound: 0, extraRows: 0,
  };
  const judge = (expected: Plain | undefined, got: ScoredValue | undefined) => {
    s.values++;
    if (norm(expected) === norm(got?.value ?? null)) { s.correct++; return; }
    s.wrong++;
    if (got?.status === "verified") s.silentErrors++; else s.caughtErrors++;
  };

  for (const [name, expected] of Object.entries(known.fields)) judge(expected, out.fields[name]);

  const pairs = pairRows(known.rows, out.rows);
  const matchedActual = new Set(pairs.map(([, j]) => j));
  s.rowsFound = pairs.length;
  for (const [i, j] of pairs) {
    const exp = known.rows[i]!, act = out.rows[j]!;
    for (const col of new Set([...Object.keys(exp), ...Object.keys(act)])) judge(exp[col], act[col]);
  }
  // Invented rows: every non-empty value is wrong.
  out.rows.forEach((row, j) => {
    if (matchedActual.has(j)) return;
    s.extraRows++;
    for (const v of Object.values(row)) if (norm(v.value) !== "") judge(null, v);
  });
  // Missing rows count against recall and field accuracy.
  const missing = known.rows.length - pairs.length;
  for (let k = 0; k < missing; k++) {
    const n = Object.values(known.rows[0] ?? {}).length;
    s.values += n; s.wrong += n; s.caughtErrors += n;
  }
  return s;
}

export interface SetScore {
  documents: number;
  fieldAccuracy: number;
  rowRecall: number;
  silentErrorRate: number;
  caughtErrorShare: number;
  byIssuer: Record<string, { documents: number; fieldAccuracy: number }>;
  byFileKind: Record<string, { documents: number; fieldAccuracy: number }>;
}

export function scoreSet(scores: DocumentScore[]): SetScore {
  const sum = (f: (d: DocumentScore) => number, list = scores) => list.reduce((a, d) => a + f(d), 0);
  const ratio = (a: number, b: number, empty = 1) => (b === 0 ? empty : a / b);
  const group = (key: (d: DocumentScore) => string) => {
    const g: Record<string, { documents: number; fieldAccuracy: number }> = {};
    for (const k of new Set(scores.map(key))) {
      const list = scores.filter((d) => key(d) === k);
      g[k] = { documents: list.length, fieldAccuracy: ratio(sum((d) => d.correct, list), sum((d) => d.values, list)) };
    }
    return g;
  };
  const verifiedOrNot = sum((d) => d.values);
  return {
    documents: scores.length,
    fieldAccuracy: ratio(sum((d) => d.correct), verifiedOrNot),
    rowRecall: ratio(sum((d) => d.rowsFound), sum((d) => d.rowsExpected)),
    silentErrorRate: ratio(sum((d) => d.silentErrors), verifiedOrNot, 0),
    caughtErrorShare: ratio(sum((d) => d.caughtErrors), sum((d) => d.wrong)),
    byIssuer: group((d) => d.issuer),
    byFileKind: group((d) => d.fileKind),
  };
}

/** Turn an extracted document and its statuses into the scorer's output format. */
export function toExtractionOutput(
  id: string,
  doc: { fields: Record<string, { value: unknown }>; rows: Record<string, { value: unknown }>[] },
  statuses: Map<string, { status: ValueStatus }>,
): ExtractionOutput {
  const plain = (v: unknown): Plain => (typeof v === "string" || typeof v === "number" ? v : null);
  return {
    id,
    fields: Object.fromEntries(Object.entries(doc.fields).map(([k, v]) => [k, {
      value: plain(v.value), status: statuses.get(`field:${k}`)?.status ?? "cannot_check" }])),
    rows: doc.rows.map((row, i) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, {
      value: plain(v.value), status: statuses.get(`row:${i}:${k}`)?.status ?? "cannot_check" }]))),
  };
}
