import { computeStatuses, runChecks, summarise } from "./checks/runner.js";
import { DEFAULT_CHECK_SETTINGS, type CheckSettings } from "./checks/types.js";
import type { DocumentTypeDefinition, ValueType } from "./definition.js";
import type { ExtractedDocument, ExtractedValue, TrustFlag } from "./document.js";
import { linesOf, type DocumentModel, type Element, type PageType } from "./model.js";
import { readTyped } from "./types/read.js";

/**
 * Review support: rebuild a document from stored values, find a reviewer's value on the page, and
 * re-run every check so one correction can clear (or raise) flags across the document.
 */

export interface StoredValue {
  value_ref: string;
  raw_text: string | null;
  value: unknown;
  grounding: string[];
  grounding_page: number | null;
  flags?: string[] | null;
  second_reading?: string | null;
}

export interface StoredPage {
  page_number: number;
  width: number | null;
  height: number | null;
  text_layer_trust: DocumentModel["pages"][number]["text_layer"];
  page_kind?: string | null;
  elements: Element[];
}

export function modelFromStored(kind: DocumentModel["kind"], pages: StoredPage[]): DocumentModel {
  return {
    kind, sha256: "",
    pages: pages.map((p) => ({
      number: p.page_number, width: p.width, height: p.height, text_layer: p.text_layer_trust, elements: p.elements,
      ...(p.page_kind ? { page_type: p.page_kind as PageType } : {}),
    })),
  };
}

export function documentFromStored(
  def: DocumentTypeDefinition,
  values: StoredValue[],
  profileState: ExtractedDocument["profileState"],
): ExtractedDocument {
  const doc: ExtractedDocument = { documentType: def.name, version: def.version, fields: {}, rows: [], profileState };
  for (const v of values) {
    const ev: ExtractedValue = {
      raw: v.raw_text ?? undefined,
      value: v.value ?? null,
      grounding: v.grounding ?? [],
      page: v.grounding_page ?? undefined,
      flags: v.flags?.length ? (v.flags as TrustFlag[]) : undefined,
      ...(v.second_reading != null ? { second: v.second_reading } : {}),
    };
    const [kind, a, b] = v.value_ref.split(":");
    if (kind === "field") doc.fields[a!] = ev;
    else if (kind === "row") (doc.rows[Number(a)] ??= {})[b!] = ev;
  }
  doc.rows = doc.rows.map((r) => r ?? {});
  return doc;
}

export function recheck(doc: ExtractedDocument, def: DocumentTypeDefinition, model: DocumentModel, settings: CheckSettings = DEFAULT_CHECK_SETTINGS) {
  const results = runChecks(doc, def, settings, { model });
  const statuses = computeStatuses(doc, results);
  return { results, statuses, summary: summarise(statuses) };
}

export function refType(ref: string, def: DocumentTypeDefinition): ValueType | null {
  const [kind, a, b] = ref.split(":");
  if (kind === "field") return def.fields[a!]?.type ?? null;
  if (kind === "row") return def.table?.columns[b!]?.type ?? null;
  return null;
}

const norm = (s: string) => s.replace(/[\s,]/g, "").toLowerCase();

/**
 * Find text on the page as a run of whole tokens (up to eight). Prefers the line the value was
 * originally read from, then its page, then anywhere. Returns null when the text is not on the page.
 */
export function findOnPage(model: DocumentModel, text: string, near: string[] = []): { grounding: string[]; page: number } | null {
  const target = norm(text);
  if (!target) return null;
  const nearSet = new Set(near);
  type Hit = { grounding: string[]; page: number; rank: number };
  let best: Hit | null = null;
  const nearPages = new Set<number>();
  const lines = linesOf(model);
  for (const l of lines) if (l.tokens.some((t) => nearSet.has(t.id))) nearPages.add(l.page);
  for (const l of lines) {
    const onLine = l.tokens.some((t) => nearSet.has(t.id));
    for (let i = 0; i < l.tokens.length; i++) {
      let acc = "";
      for (let j = i; j < Math.min(l.tokens.length, i + 8); j++) {
        acc += norm(l.tokens[j]!.text);
        if (acc === target) {
          const rank = onLine ? 0 : nearPages.has(l.page) ? 1 : 2;
          if (!best || rank < best.rank) best = { grounding: l.tokens.slice(i, j + 1).map((t) => t.id), page: l.page, rank };
          break;
        }
        if (!target.startsWith(acc)) break;
      }
    }
  }
  return best ? { grounding: best.grounding, page: best.page } : null;
}

export type CorrectionInput = { raw: string; notOnPage?: boolean; reason?: string };

/** Turn a reviewer's typed text into a new value: typed by the definition, grounded on the page. */
export function correctedValue(
  ref: string,
  input: CorrectionInput,
  def: DocumentTypeDefinition,
  model: DocumentModel,
  previous: ExtractedValue | undefined,
): { ok: true; value: ExtractedValue } | { ok: false; reason: string } {
  const raw = input.raw.trim();
  if (raw === "") return { ok: true, value: { value: null, grounding: [] } };
  const type = refType(ref, def);
  if (!type) return { ok: false, reason: `unknown value ${ref}` };
  const col = ref.split(":")[2];
  const typed = readTyped(type, raw, { absolute: col === "debit" || col === "credit" });
  if (!typed.ok) return { ok: false, reason: typed.reason };
  const found = findOnPage(model, raw, previous?.grounding ?? []);
  if (found) return { ok: true, value: { raw, value: typed.value, grounding: found.grounding, page: found.page } };
  if (!input.notOnPage) return { ok: false, reason: "not found on the page: mark it \"not on the page\" with a reason" };
  if (!input.reason?.trim()) return { ok: false, reason: "a reason is required for a value that is not on the page" };
  return { ok: true, value: { raw, value: typed.value, grounding: [] } };
}
