import { computeStatuses, runChecks, summarise } from "./checks/runner.js";
import { DEFAULT_CHECK_SETTINGS, type CheckSettings } from "./checks/types.js";
import { accountKey, statementFacts, type StatementFacts } from "./checks/cross.js";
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

export function recheck(
  doc: ExtractedDocument, def: DocumentTypeDefinition, model: DocumentModel, settings: CheckSettings = DEFAULT_CHECK_SETTINGS,
  others: StatementFacts[] = [],
) {
  const results = runChecks(doc, def, settings, { model, others });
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

/** Runs one SQL statement and returns its rows (the worker's and the API's database clients both fit). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RowQuery = (sql: string, params: unknown[]) => Promise<any[]>;

/**
 * Other statements of the same account, from their latest stored values, for the checks across
 * statements. Declined and failed documents are left out; at most 24, nearest periods first.
 */
export async function loadOtherStatements(
  query: RowQuery, def: DocumentTypeDefinition, documentId: string, accountNumber: string | null | undefined,
): Promise<StatementFacts[]> {
  const key = accountNumber ? accountKey(accountNumber) : "";
  if (key.length < 6 || /X{2,}/i.test(accountNumber!)) return [];
  const docs = await query(
    `select d.id, f.original_name, d.status from documents d join files f on f.id = d.file_id
     join lateral (select value from extracted_values v where v.document_id = d.id and v.read_no = d.read_no
                   and v.value_ref = 'field:account_number' order by value_version desc limit 1) a on true
     where d.id <> $1 and d.status in ('in_review', 'approved')
       -- Known-answer copies are left out, and a copy is not checked against its own source.
       and d.audit_of is null and d.id is distinct from (select audit_of from documents where id = $1)
       and upper(regexp_replace(a.value #>> '{}', '[^0-9A-Za-z]', '', 'g')) = $2
     order by d.created_at desc limit 24`, [documentId, key]) as { id: string; original_name: string; status: string }[];
  if (!docs.length) return [];
  const values = await query(
    `select distinct on (v.document_id, v.value_ref) v.document_id, v.value_ref, v.raw_text, v.value, v.grounding, v.grounding_page
     from extracted_values v join documents d on d.id = v.document_id and v.read_no = d.read_no
     where v.document_id = any($1::uuid[])
     order by v.document_id, v.value_ref, v.value_version desc`, [docs.map((d) => d.id)]) as (StoredValue & { document_id: string })[];
  return docs.flatMap((d) => {
    const doc = documentFromStored(def, values.filter((v) => v.document_id === d.id), "trusted");
    const f = statementFacts(doc, { documentId: d.id, name: d.original_name, approved: d.status === "approved" });
    return f ? [f] : [];
  });
}
