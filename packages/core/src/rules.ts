/**
 * Rules (build plan: "a condition and an action, as structured data"). A rule changes how the rows
 * a profile read are taken: it can drop a row, move or swap values between columns, clear a value
 * that is not really one, or join a row's narration to the row above. Every action moves or removes
 * values that were read from the page, with their grounding; no action types a value, so a rule can
 * never put text into the output that is not on the page.
 *
 * Conditions come from a fixed list and are evaluated by code. A rule applies at its scope (one
 * issuer and layout version to start), and while it is a candidate the values it touches stay
 * Needs a look.
 */
import { z } from "zod";
import type { ExtractedDocument, ExtractedValue, Row } from "./document.js";
import { cellRef } from "./document.js";
import type { DocumentModel, Element } from "./model.js";

const text = z.string().min(1).max(200);

export type RuleCondition =
  | { field: string; op: "equals" | "contains" | "starts_with" | "ends_with"; value: string }
  | { field: string; op: "is_empty" | "not_empty" }
  | { all: RuleCondition[] }
  | { any: RuleCondition[] }
  | { not: RuleCondition };

export const ruleConditionSchema: z.ZodType<RuleCondition> = z.lazy(() =>
  z.union([
    z.object({ field: z.string().min(1), op: z.enum(["equals", "contains", "starts_with", "ends_with"]), value: text }).strict(),
    z.object({ field: z.string().min(1), op: z.enum(["is_empty", "not_empty"]) }).strict(),
    z.object({ all: z.array(ruleConditionSchema).min(1).max(8) }).strict(),
    z.object({ any: z.array(ruleConditionSchema).min(1).max(8) }).strict(),
    z.object({ not: ruleConditionSchema }).strict(),
  ]),
);

export const ruleActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("skip_row") }).strict(),
  z.object({ kind: z.literal("move_value"), from: z.string().min(1), to: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("swap_values"), a: z.string().min(1), b: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("clear_value"), field: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("merge_into_previous") }).strict(),
]);
export type RuleAction = z.infer<typeof ruleActionSchema>;

export const ruleScopeSchema = z.object({
  issuer: z.string().min(1),
  /** One layout version, or null for every layout of this issuer. */
  layoutVersion: z.number().int().positive().nullable(),
}).strict();
export type RuleScope = z.infer<typeof ruleScopeSchema>;

export const ruleSchema = z.object({
  id: z.string(),
  documentType: z.string(),
  condition: ruleConditionSchema,
  action: ruleActionSchema,
  scope: ruleScopeSchema,
  state: z.enum(["candidate", "trusted", "retired"]).default("candidate"),
  /** The words a reviewer typed, kept with the rule. */
  sourceInstruction: z.string().nullable().optional(),
});
export type Rule = z.output<typeof ruleSchema>;

/** What a reviewer (or the instruction interpreter) proposes: a condition, an action and how wide. */
export const ruleProposalSchema = z.object({
  condition: ruleConditionSchema,
  action: ruleActionSchema,
  /** false: this layout of the bank only (the default); true: every layout of this bank. */
  allLayouts: z.boolean().default(false),
  instruction: z.string().max(500).nullish(),
});
export type RuleProposal = z.input<typeof ruleProposalSchema>;

/** The special condition field: the whole printed line(s) the row was read from. */
export const LINE_FIELD = "line";

export interface RuleChange {
  ruleId: string;
  action: RuleAction["kind"];
  /** Row number as read, before any rule ran (0-based). */
  row: number;
  /** One line for review: what the rule did to this row. */
  description: string;
  /** Value references the change touched, in the rows as they are after every rule ran. */
  refs: string[];
}

export interface RuleRun {
  doc: ExtractedDocument;
  changes: RuleChange[];
  /** Rules that applied to nothing; a rule that never applies is worth a look. */
  unused: string[];
}

/** Fields a rule may name: the definition's columns, plus "line" in conditions. */
export function checkRuleFields(rule: Pick<Rule, "condition" | "action">, columns: string[]): string[] {
  const problems: string[] = [];
  const known = new Set(columns);
  const visit = (c: RuleCondition) => {
    if ("all" in c) c.all.forEach(visit);
    else if ("any" in c) c.any.forEach(visit);
    else if ("not" in c) visit(c.not);
    else if (c.field !== LINE_FIELD && !known.has(c.field)) problems.push(`condition names unknown column "${c.field}"`);
  };
  visit(rule.condition);
  const a = rule.action;
  for (const f of a.kind === "move_value" ? [a.from, a.to] : a.kind === "swap_values" ? [a.a, a.b] : a.kind === "clear_value" ? [a.field] : []) {
    if (!known.has(f)) problems.push(`action names unknown column "${f}"`);
  }
  if (a.kind === "move_value" && a.from === a.to) problems.push("move_value needs two different columns");
  if (a.kind === "swap_values" && a.a === a.b) problems.push("swap_values needs two different columns");
  return problems;
}

export function ruleInScope(rule: Rule, issuer: string, layoutVersion: number, documentType: string): boolean {
  return rule.state !== "retired" && rule.documentType === documentType && rule.scope.issuer === issuer
    && (rule.scope.layoutVersion === null || rule.scope.layoutVersion === layoutVersion);
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

function lineTextOf(row: Row, model: DocumentModel | undefined, lineOfWord: Map<string, Element> | undefined): string {
  if (!model || !lineOfWord) return Object.values(row).map((v) => v.raw ?? "").filter(Boolean).join(" ");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of Object.values(row)) for (const id of v.grounding) {
    const line = lineOfWord.get(id);
    if (line && !seen.has(line.id)) { seen.add(line.id); out.push(line.text); }
  }
  return out.join(" ");
}

export function evaluateCondition(c: RuleCondition, row: Row, line: string): boolean {
  if ("all" in c) return c.all.every((x) => evaluateCondition(x, row, line));
  if ("any" in c) return c.any.some((x) => evaluateCondition(x, row, line));
  if ("not" in c) return !evaluateCondition(c.not, row, line);
  const raw = c.field === LINE_FIELD ? line : (row[c.field]?.raw ?? "");
  const have = norm(raw);
  switch (c.op) {
    case "is_empty": return have === "";
    case "not_empty": return have !== "";
    case "equals": return have === norm(c.value);
    case "contains": return have.includes(norm(c.value));
    case "starts_with": return have.startsWith(norm(c.value));
    case "ends_with": return have.endsWith(norm(c.value));
  }
}

const EMPTY: ExtractedValue = { value: null, grounding: [] };
const isEmpty = (v: ExtractedValue | undefined) => !v || ((v.value === null || v.value === undefined || v.value === "") && !v.raw);
const shown = (v: ExtractedValue | undefined) => (v?.raw ? `"${v.raw}"` : "empty");

/**
 * Apply rules, in order, to the rows a profile read. Values a candidate rule touched get the
 * "new_hint" flag, so they stay Needs a look; a dropped or merged row flags the row after it.
 */
export function applyRules(doc: ExtractedDocument, rules: Rule[], model?: DocumentModel): RuleRun {
  const lineOfWord = model ? new Map<string, Element>() : undefined;
  if (model && lineOfWord) {
    for (const p of model.pages) for (const e of p.elements) if (e.kind === "line") for (const c of e.children ?? []) lineOfWord.set(c, e);
  }
  // Each row keeps the number it was read with, so every change names the row a reviewer saw.
  let rows: { n: number; row: Row }[] = doc.rows.map((row, n) => ({ n, row: { ...row } }));
  const changes: RuleChange[] = [];
  const unused: string[] = [];
  // Which row object (and fields) each change touched; turned into refs once the rows are final.
  const touchedRows: { change: RuleChange; row: Row | undefined; fields: string[] | "all" }[] = [];
  const touch = (row: Row, field: string, candidate: boolean) => {
    if (!candidate || !row[field]) return;
    row[field] = { ...row[field]!, flags: [...new Set([...(row[field]!.flags ?? []), "new_hint" as const])] };
  };
  const touchAll = (row: Row | undefined, candidate: boolean) => { if (row) for (const f of Object.keys(row)) touch(row, f, candidate); };

  for (const rule of rules) {
    const candidate = rule.state !== "trusted";
    const before = changes.length;
    const next: { n: number; row: Row }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const { n, row } = rows[i]!;
      if (!evaluateCondition(rule.condition, row, lineTextOf(row, model, lineOfWord))) { next.push(rows[i]!); continue; }
      const a = rule.action;
      const say = (description: string, on: Row | undefined, fields: string[] | "all") => {
        const change: RuleChange = { ruleId: rule.id, action: a.kind, row: n, description, refs: [] };
        changes.push(change);
        touchedRows.push({ change, row: on, fields });
      };
      if (a.kind === "skip_row") {
        say(`row ${n + 1} dropped`, rows[i + 1]?.row, "all");
        if (rows[i + 1]) touchAll(rows[i + 1]!.row, candidate);
        continue;
      }
      if (a.kind === "merge_into_previous") {
        const prev = next[next.length - 1];
        const moneyLike = Object.entries(row).some(([f, v]) => f !== "narration" && f !== "reference" && !isEmpty(v) && typeof v.value === "number");
        if (!prev || moneyLike || isEmpty(row.narration)) { next.push(rows[i]!); continue; }
        const p = prev.row.narration ?? EMPTY;
        const raw = [p.raw, row.narration!.raw].filter(Boolean).join(" ");
        prev.row.narration = { ...p, raw, value: raw, grounding: [...p.grounding, ...row.narration!.grounding] };
        touch(prev.row, "narration", candidate);
        say(`row ${n + 1}'s narration ${shown(row.narration)} joined to row ${prev.n + 1}`, prev.row, ["narration"]);
        continue;
      }
      if (a.kind === "move_value") {
        if (isEmpty(row[a.from]) || !isEmpty(row[a.to])) { next.push(rows[i]!); continue; }
        say(`row ${n + 1}: ${shown(row[a.from])} moved from ${a.from} to ${a.to}`, row, [a.from, a.to]);
        row[a.to] = row[a.from]!;
        row[a.from] = { ...EMPTY, page: row[a.to]!.page };
        touch(row, a.to, candidate); touch(row, a.from, candidate);
      } else if (a.kind === "swap_values") {
        if (isEmpty(row[a.a]) && isEmpty(row[a.b])) { next.push(rows[i]!); continue; }
        say(`row ${n + 1}: ${a.a} ${shown(row[a.a])} and ${a.b} ${shown(row[a.b])} swapped`, row, [a.a, a.b]);
        [row[a.a], row[a.b]] = [row[a.b] ?? EMPTY, row[a.a] ?? EMPTY];
        touch(row, a.a, candidate); touch(row, a.b, candidate);
      } else if (a.kind === "clear_value") {
        if (isEmpty(row[a.field])) { next.push(rows[i]!); continue; }
        say(`row ${n + 1}: ${a.field} ${shown(row[a.field])} cleared`, row, [a.field]);
        row[a.field] = { ...EMPTY, page: row[a.field]!.page };
        touch(row, a.field, candidate);
      }
      next.push(rows[i]!);
    }
    rows = next;
    if (changes.length === before) unused.push(rule.id);
  }
  const final = rows.map((r) => r.row);
  for (const t of touchedRows) {
    const i = t.row ? final.indexOf(t.row) : -1;
    if (i < 0) continue; // the row was later dropped or merged by another rule
    t.change.refs = (t.fields === "all" ? Object.keys(t.row!) : t.fields).map((f) => cellRef(i, f));
  }
  return { doc: { ...doc, rows: final }, changes, unused };
}
