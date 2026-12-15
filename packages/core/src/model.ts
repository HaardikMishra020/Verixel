/**
 * The document model as the parser service returns it (services/parser/verixel_parser/model.py).
 * Every word, line and cell has a stable ID; values point at these IDs.
 */

export interface Element {
  id: string;
  kind: "word" | "line" | "cell";
  text: string;
  x0?: number | null;
  y0?: number | null;
  x1?: number | null;
  y1?: number | null;
  row?: number | null;
  col?: number | null;
  children?: string[];
  source: string;
  /** OCR words: the second, independent reading of the same place (4.4) and its score. */
  second_text?: string | null;
  second_score?: number | null;
}

export interface Page {
  number: number;
  name?: string | null;
  width?: number | null;
  height?: number | null;
  /** ocr: the page is a picture and its words come from OCR. */
  text_layer: "trusted" | "distrusted" | "none" | "unknown" | "ocr";
  text_layer_notes?: string[];
  /** Text against picture: how many numbers were compared with OCR of the page, and which differed. */
  text_check?: { checked: number; mismatches: { id: string; text: string; seen: string; score: number }[] };
  /** statement, cover, terms, blank or unknown (a picture page OCR has not read). Missing on old models. */
  page_type?: PageType;
  page_type_reason?: string | null;
  /** Picture pages only: the quality gate's measures and issues. */
  quality?: PageQuality | null;
  elements: Element[];
}

export type PageType = "statement" | "cover" | "terms" | "blank" | "unknown";

export interface PageQuality {
  blank: boolean;
  dpi?: number;
  sharpness?: number;
  contrast?: number;
  skew?: number;
  cut_edges?: string[];
  issues: string[];
  /** An issue that makes reading unreliable: ask for a better copy. */
  too_poor: boolean;
  /** The weakest measure as a share of its threshold, 0 to 1. */
  score: number | null;
}

export interface DocumentModel {
  kind: "pdf" | "xlsx" | "xls" | "docx" | "image";
  sha256: string;
  pages: Page[];
  needs_password?: boolean;
  notes?: string[];
}

/** A token on a line: a PDF word (with x positions) or a sheet/table cell (with a column index). */
export interface Token {
  id: string;
  text: string;
  x0?: number;
  x1?: number;
  col?: number;
}

export interface Line {
  page: number;
  /** Line or row identifier, for notes. */
  id: string;
  tokens: Token[];
  text: string;
}

const words = (text: string) => text.split(/\s+/).filter(Boolean);

/** Turn every page into lines of tokens: PDF lines with their words, sheet rows with their cells. */
export function linesOf(model: DocumentModel): Line[] {
  const out: Line[] = [];
  for (const page of model.pages) {
    const byId = new Map(page.elements.map((e) => [e.id, e]));
    const lines = page.elements.filter((e) => e.kind === "line" && e.children?.length);
    if (lines.length) {
      for (const l of lines) {
        const tokens = l.children!
          .map((id) => byId.get(id))
          .filter((w): w is Element => !!w)
          .map((w) => ({ id: w.id, text: w.text, x0: w.x0 ?? undefined, x1: w.x1 ?? undefined }));
        out.push({ page: page.number, id: l.id, tokens, text: tokens.map((t) => t.text).join(" ") });
      }
      continue;
    }
    // Cells (sheets, Word tables) grouped by row; lone lines (Word paragraphs) as single tokens.
    const rows = new Map<number, Token[]>();
    for (const e of page.elements) {
      // A cell or paragraph holding several words gives one token per word, all grounded to the
      // element, so labels, "to" between two dates and values inside it are found as on a PDF.
      if (e.kind === "cell" && e.row != null) {
        const list = rows.get(e.row) ?? [];
        list.push(...words(e.text).map((text) => ({ id: e.id, text, col: e.col ?? undefined })));
        rows.set(e.row, list);
      } else if (e.kind === "line") {
        out.push({ page: page.number, id: e.id, tokens: words(e.text).map((text) => ({ id: e.id, text })), text: e.text });
      }
    }
    for (const r of [...rows.keys()].sort((a, b) => a - b)) {
      const tokens = rows.get(r)!.sort((a, b) => (a.col ?? 0) - (b.col ?? 0));
      out.push({ page: page.number, id: `${page.number}:r${r}`, tokens, text: tokens.map((t) => t.text).join(" ") });
    }
  }
  return out;
}

export function elementIndex(model: DocumentModel): Map<string, { el: Element; page: number }> {
  const m = new Map<string, { el: Element; page: number }>();
  for (const p of model.pages) for (const e of p.elements) m.set(e.id, { el: e, page: p.number });
  return m;
}
