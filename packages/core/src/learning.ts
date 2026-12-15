import { linesOf, type DocumentModel, type Line } from "./model.js";

/**
 * Learned items other than layout profiles (Phase 3.7). Both are data and both are hints: an alias
 * suggests which words on a new layout name a column, an example shows how a region was read
 * correctly. Code still reads and checks every value.
 */

/** A label and the field it means, learned from a saved layout. */
export interface KnownAlias {
  kind: "column" | "field";
  field: string;
  label: string;
  state: "candidate" | "trusted";
  /** How many layouts use this label for this field. */
  layouts: number;
}

export interface LabelFound extends KnownAlias {
  page: number;
  lineId: string;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a label occurs in a line, as a whole phrase (not inside a longer word). */
function spanOf(lineText: string, label: string): [number, number] | null {
  const m = new RegExp(`(^|[^a-z0-9])(${escape(norm(label))})(?=$|[^a-z0-9])`).exec(norm(lineText));
  if (!m) return null;
  const start = m.index + m[1]!.length;
  return [start, start + m[2]!.length];
}

const better = (a: KnownAlias, b: KnownAlias) =>
  (a.state === "trusted" ? 1 : 0) - (b.state === "trusted" ? 1 : 0) || a.layouts - b.layouts || a.label.length - b.label.length;

/**
 * Known labels on a new document. Columns are looked for on one line: the line where the most
 * different columns' labels occur (at least two), which is the table header. Where labels overlap
 * ("Amount" inside "Debit Amount") the longer one wins, so no words are claimed twice. Header fields
 * are looked for on the first page, then on any page: the first line with the label.
 */
export function findKnownLabels(model: DocumentModel, aliases: KnownAlias[]): LabelFound[] {
  const lines = linesOf(model);
  const firstPage = model.pages[0]?.number;
  const out: LabelFound[] = [];

  const columnAliases = aliases.filter((a) => a.kind === "column");
  let header: { line: Line; picked: KnownAlias[] } | null = null;
  for (const line of lines) {
    const hits = columnAliases.flatMap((a) => {
      const span = spanOf(line.text, a.label);
      return span ? [{ a, span }] : [];
    });
    // Resolve overlaps first, so "Opening Balance" is one label, not "Opening Balance" and "Balance".
    const taken: [number, number][] = [];
    const picked: KnownAlias[] = [];
    for (const { a, span } of hits.sort((x, y) => y.a.label.length - x.a.label.length || better(y.a, x.a))) {
      if (picked.some((p) => p.field === a.field) || taken.some(([s, e]) => span[0] < e && s < span[1])) continue;
      taken.push(span);
      picked.push(a);
    }
    if (picked.length >= 2 && (!header || picked.length > header.picked.length)) header = { line, picked };
  }
  if (header) for (const a of header.picked) out.push({ ...a, page: header.line.page, lineId: header.line.id });

  const byField = new Map<string, KnownAlias[]>();
  for (const a of aliases.filter((x) => x.kind === "field")) byField.set(a.field, [...(byField.get(a.field) ?? []), a]);
  for (const [, list] of byField) {
    for (const a of [...list].sort((x, y) => better(y, x))) {
      // Page 1 first (most header fields are there); a closing balance is often on the last page.
      const line = lines.find((l) => l.page === firstPage && spanOf(l.text, a.label)) ?? lines.find((l) => spanOf(l.text, a.label));
      if (line) { out.push({ ...a, page: line.page, lineId: line.id }); break; }
    }
  }
  return out;
}

/** The lines of a page that hold the given elements: the region a corrected example keeps. */
export interface ExampleRegion {
  page: number;
  line_ids: string[];
  lines: string[];
  /** Union of the lines' boxes in page units, when the elements have positions. */
  bbox: [number, number, number, number] | null;
}

export function exampleRegion(model: DocumentModel, elementIds: string[]): ExampleRegion | null {
  const ids = new Set(elementIds);
  if (!ids.size) return null;
  const hit = linesOf(model).filter((l) => ids.has(l.id) || l.tokens.some((t) => ids.has(t.id)));
  if (!hit.length) return null;
  const page = hit[0]!.page;
  const lines = hit.filter((l) => l.page === page);
  const pageModel = model.pages.find((p) => p.number === page);
  const byId = new Map(pageModel?.elements.map((e) => [e.id, e]) ?? []);
  let bbox: [number, number, number, number] | null = null;
  for (const l of lines) {
    for (const id of [l.id, ...l.tokens.map((t) => t.id)]) {
      const e = byId.get(id);
      if (e?.x0 == null || e.y0 == null || e.x1 == null || e.y1 == null) continue;
      bbox = bbox
        ? [Math.min(bbox[0], e.x0), Math.min(bbox[1], e.y0), Math.max(bbox[2], e.x1), Math.max(bbox[3], e.y1)]
        : [e.x0, e.y0, e.x1, e.y1];
    }
  }
  return { page, line_ids: lines.map((l) => l.id), lines: lines.map((l) => l.text), bbox };
}
