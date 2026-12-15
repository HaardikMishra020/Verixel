import type { DocumentTypeDefinition } from "../definition.js";
import { normLabel } from "./reader.js";
import { defineLayoutProfile, type LayoutProfile } from "./schema.js";

/**
 * A reviewer maps a layout on the page: "this header word is the Withdrawals column", "this label
 * precedes the account number". The mapping becomes a candidate layout profile: data, narrow in
 * scope (this issuer, this layout), and never trusted until approved documents bear it out.
 */

export interface LayoutMapping {
  issuer: string;
  /** Text on the first pages that names the issuer; defaults to the issuer name. */
  identifyText?: string;
  /** Column name → the header label as it reads on the page. Helper columns: amount, type. */
  columns: Record<string, string>;
  /** Header field → the label that precedes its value on the same line. */
  header?: Record<string, string>;
  /** Lines to drop when they start with any of these, e.g. "Page Total". */
  skipLinesStarting?: string[];
  /** Lines that end the table on a page, e.g. "Closing Balance". */
  endLinesStarting?: string[];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const slug = (s: string) => normLabel(s).replace(/ /g, "-") || "issuer";

export type MappingResult = { ok: true; profile: LayoutProfile } | { ok: false; errors: string[] };

export function profileFromMapping(
  m: LayoutMapping,
  def: DocumentTypeDefinition,
  opts: { id?: string; layoutVersion?: number; base?: LayoutProfile; source?: LayoutProfile["source"] } = {},
): MappingResult {
  const errors: string[] = [];
  const known = new Set([...Object.keys(def.table?.columns ?? {}), "amount", "type"]);
  const columns = Object.fromEntries(Object.entries(m.columns).filter(([, label]) => label?.trim()));
  for (const name of Object.keys(columns)) if (!known.has(name)) errors.push(`unknown column ${name}`);
  if (!m.issuer?.trim()) errors.push("name the issuer (the bank)");
  if (!columns.date) errors.push("map the date column");
  const hasSeparate = !!(columns.debit || columns.credit);
  if (!hasSeparate && !columns.amount) errors.push("map the debit and credit columns, or a single amount column");
  if (hasSeparate && columns.amount) errors.push("map either debit/credit columns or one amount column, not both");
  const labels = Object.values(columns).map(normLabel);
  if (new Set(labels).size !== labels.length) errors.push("two columns have the same header label");

  const header: LayoutProfile["header"] = {};
  const byLabel = new Map<string, string[]>();
  for (const [field, label] of Object.entries(m.header ?? {})) {
    if (!label?.trim()) continue;
    if (!(field in def.fields)) { errors.push(`unknown field ${field}`); continue; }
    byLabel.set(normLabel(label), [...(byLabel.get(normLabel(label)) ?? []), field]);
    header[field] = { labels: [label.trim()], occurrence: field === "closing_balance" ? "last" : "first" };
  }
  // One label for both ends of the period ("Statement Period: 01/04/2024 to 30/04/2024").
  for (const fields of byLabel.values()) {
    if (fields.includes("period_from") && fields.includes("period_to")) {
      header.period_from = { ...header.period_from!, part: 0 };
      header.period_to = { ...header.period_to!, part: 1 };
    }
  }
  if (errors.length) return { ok: false, errors };

  const amounts: LayoutProfile["table"]["amounts"] = columns.amount
    ? columns.type
      ? { style: "single_column_with_type", column: "amount", typeColumn: "type", debitValues: ["DR", "D", "DEBIT"], creditValues: ["CR", "C", "CREDIT"] }
      : { style: "single_column_signed", column: "amount" }
    : { style: "separate_columns" };
  const startsWith = (list: string[] | undefined) =>
    (list ?? []).filter((s) => s.trim()).map((s) => ({ lineMatches: `^\\s*${esc(s.trim())}` }));

  const profile = defineLayoutProfile({
    id: opts.id ?? `${slug(m.issuer)}-mapped`,
    documentType: def.name,
    issuer: m.issuer.trim(),
    layoutVersion: opts.layoutVersion ?? 1,
    state: "candidate",
    source: opts.source ?? "map-correction",
    identify: { anyText: [m.identifyText?.trim() || m.issuer.trim()] },
    header,
    table: {
      columns: Object.fromEntries(Object.entries(columns).map(([k, label]) => [k, { labels: [label.trim()] }])),
      // Every mapped column was read off one header line, so all must be on it.
      headerRequires: Object.keys(columns),
      amounts,
      skip: m.skipLinesStarting ? startsWith(m.skipLinesStarting) : opts.base?.table.skip ?? [],
      end: m.endLinesStarting ? startsWith(m.endLinesStarting) : opts.base?.table.end ?? [],
    },
  });
  return { ok: true, profile };
}

/** The mapping a profile stands for, to pre-fill the editor. */
export function mappingFromProfile(p: LayoutProfile): LayoutMapping {
  const unRe = (r?: string) => (r ?? "").replace(/^\^\\s\*/, "").replace(/^\^/, "").replace(/\\(.)/g, "$1");
  return {
    issuer: p.issuer,
    identifyText: p.identify.anyText[0],
    columns: Object.fromEntries(Object.entries(p.table.columns).map(([k, c]) => [k, c.labels[0]!])),
    header: Object.fromEntries(Object.entries(p.header).map(([k, h]) => [k, h.labels[0]!])),
    skipLinesStarting: p.table.skip.map((s) => unRe(s.lineMatches)).filter(Boolean),
    endLinesStarting: p.table.end.map((s) => unRe(s.lineMatches)).filter(Boolean),
  };
}
