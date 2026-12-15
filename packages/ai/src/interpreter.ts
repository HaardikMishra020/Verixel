import type Anthropic from "@anthropic-ai/sdk";
import { checkRuleFields, ruleProposalSchema, type RuleCondition, type RuleProposal } from "@verixel/core";
import type { AiGateway } from "./gateway.js";
import { maskText } from "@verixel/core";

/**
 * The instruction interpreter (build plan 5.2). A reviewer says in words what is wrong with how
 * rows of a layout are taken ("the INT.PD rows are credits"); the interpreter turns that into a
 * structured rule from the fixed list of conditions and actions. It can look at the document's
 * rows, preview a draft on this document and replay it over approved documents. It never types a
 * value: a rule only moves or removes what was read from the page, and every text a condition
 * matches must occur on the page. Its answer is a draft that a person previews and saves; nothing
 * it proposes is applied until then, and a saved rule starts as a candidate.
 */

export const INTERPRETER_PROMPT_VERSION = "interpreter-v1";

type Tool = Anthropic.Beta.BetaTool;
type MessageParam = Anthropic.Beta.BetaMessageParam;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;

/** One row as read, by column: the raw text, or null for an empty cell. */
export interface InterpreterRow { n: number; cells: Record<string, string | null> }

export interface RulePreviewSummary {
  changes: { row: number; description: string }[];
  failedBefore: string[];
  failedAfter: string[];
  replay: { documents: number; harmed: number; fixed: number };
}

export interface InterpreterOptions {
  gateway: AiGateway;
  instruction: string;
  columns: string[];
  rows: InterpreterRow[];
  /** The bank and layout the rule would be scoped to, for the prompt. */
  issuer: string;
  /** Code's preview: what the draft changes here, the checks before and after, and the replay. Throws if the draft is invalid. */
  preview: (p: RuleProposal) => Promise<RulePreviewSummary>;
  documentId?: string | null;
  stepLimit?: number;
  /** The document's sensitive field values: masked in everything sent (the gateway does it). */
  sensitive?: { field: string; text: string }[];
}

export interface InterpreterResult {
  ok: boolean;
  proposal?: RuleProposal;
  preview?: RulePreviewSummary;
  /** The model's explanation, for the reviewer. */
  explanation?: string;
  steps: number;
  notes: string[];
  reason?: string;
}

const conditionJson = {
  description: "A condition on a row. Either {field, op, value?} or {all: [...]}, {any: [...]}, {not: {...}}. field is a column name or \"line\" (the whole printed line). op is equals, contains, starts_with, ends_with (these need value, matched case-insensitively), is_empty or not_empty.",
  type: "object",
  properties: {
    field: { type: "string" }, op: { type: "string", enum: ["equals", "contains", "starts_with", "ends_with", "is_empty", "not_empty"] },
    value: { type: "string" }, all: { type: "array", items: { type: "object" } }, any: { type: "array", items: { type: "object" } }, not: { type: "object" },
  },
} as const;
const actionJson = {
  description: "One action: {kind: \"skip_row\"} (not a transaction), {kind: \"move_value\", from, to}, {kind: \"swap_values\", a, b}, {kind: \"clear_value\", field} (a text that is not a value), {kind: \"merge_into_previous\"} (a narration line that belongs to the row above).",
  type: "object",
  properties: {
    kind: { type: "string", enum: ["skip_row", "move_value", "swap_values", "clear_value", "merge_into_previous"] },
    from: { type: "string" }, to: { type: "string" }, a: { type: "string" }, b: { type: "string" }, field: { type: "string" },
  },
  required: ["kind"],
} as const;
const ruleJson = {
  type: "object",
  properties: {
    condition: conditionJson, action: actionJson,
    all_layouts: { type: "boolean", description: "Apply to every layout of this bank, not only this one. Default false; only when the instruction says so." },
  },
  required: ["condition", "action"],
} as const;

export const INTERPRETER_TOOLS: Tool[] = [
  {
    name: "show_rows",
    description: "Show the document's rows as read, 30 at a time from start (0-based), with each column's text.",
    input_schema: { type: "object", properties: { start: { type: "integer" }, contains: { type: "string", description: "Only rows with this text in any column (case-insensitive)." } } },
  },
  {
    name: "preview_rule",
    description: "Let code apply a draft rule to this document. Returns each change, the failed checks before and after, and a replay over approved documents of this layout (harmed: values that were approved as right and would change).",
    input_schema: ruleJson as unknown as Tool["input_schema"],
  },
  {
    name: "propose_rule",
    description: "Propose the final rule with a short explanation for the reviewer. Accepted only if it changes something here and harms no approved document. After it is accepted, stop.",
    input_schema: { ...ruleJson, properties: { ...ruleJson.properties, explanation: { type: "string" } }, required: ["condition", "action", "explanation"] } as unknown as Tool["input_schema"],
  },
];

export function interpreterSystem(columns: string[], issuer: string): string {
  return `You turn a reviewer's instruction about a bank statement into one structured rule for how rows of this bank's layout (${issuer}) are taken.
Columns: ${columns.join(", ")}. The special condition field "line" is the whole printed line.

A rule is a condition on a row and one action from a fixed list. A rule only moves or removes text that was read from the page: it can never type a value. If the instruction asks for something no rule can do (typing a value, changing a number), do not propose a rule; say why instead.

How you work:
- Look at the rows the instruction is about with show_rows (use contains to find them).
- Write the narrowest condition that picks exactly those rows: prefer starts_with on the narration over contains, and text that is printed on the page.
- Check it with preview_rule: the changes should be the ones the reviewer meant, failed checks should not increase, and harmed must be 0.
- Then call propose_rule once, with a one or two sentence explanation. You have a limited number of tool calls.
- Some digits are masked with X; that is expected.`;
}

const fmtRow = (r: InterpreterRow) =>
  `row ${r.n + 1}: ` + Object.entries(r.cells).map(([k, v]) => `${k}=${v == null ? "∅" : JSON.stringify(maskText(v))}`).join(" ");

/** Every text a condition matches, so code can check each one is on the page. */
function conditionTexts(c: RuleCondition): string[] {
  if ("all" in c) return c.all.flatMap(conditionTexts);
  if ("any" in c) return c.any.flatMap(conditionTexts);
  if ("not" in c) return conditionTexts(c.not);
  return "value" in c && c.value ? [c.value] : [];
}

export async function interpretInstruction(o: InterpreterOptions): Promise<InterpreterResult> {
  const stepLimit = o.stepLimit ?? 6;
  const notes: string[] = [];
  const pageText = o.rows.map((r) => Object.values(r.cells).filter(Boolean).join(" ")).join("\n").toLowerCase();

  /** The model's draft → a proposal code accepts, or the reasons it does not. */
  function parse(input: Record<string, unknown>): { proposal?: RuleProposal; error?: string } {
    const parsed = ruleProposalSchema.safeParse({
      condition: input.condition, action: input.action, allLayouts: input.all_layouts === true,
      instruction: o.instruction,
    });
    if (!parsed.success) return { error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
    const problems = checkRuleFields(parsed.data, o.columns);
    // Masked digits read as X here; the reviewer's page has them, so only unmasked text is checked.
    const off = conditionTexts(parsed.data.condition).filter((t) => !/x{2,}/i.test(t) && !pageText.includes(t.toLowerCase()));
    if (off.length) problems.push(`the condition matches text that is not on this document: ${off.map((t) => `"${t}"`).join(", ")}`);
    return problems.length ? { error: problems.join("; ") } : { proposal: parsed.data };
  }

  const intro = `The reviewer's instruction: "${o.instruction}"
The document has ${o.rows.length} rows. The first rows:
${o.rows.slice(0, 12).map(fmtRow).join("\n")}
Turn the instruction into one rule, check it with preview_rule, then propose it with propose_rule.`;
  const messages: MessageParam[] = [{ role: "user", content: intro }];
  const system = interpreterSystem(o.columns, o.issuer);
  let steps = 0;
  let nudged = false;

  while (steps < stepLimit) {
    const res = await o.gateway.call(
      { purpose: "interpreter", promptVersion: INTERPRETER_PROMPT_VERSION, documentId: o.documentId, sensitive: o.sensitive },
      { system, messages, tools: INTERPRETER_TOOLS, effort: "medium" },
    );
    messages.push({ role: "assistant", content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
    if (res.stopReason === "refusal") return { ok: false, steps, notes, reason: "the model declined this instruction" };
    const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (!calls.length) {
      const said = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join(" ").trim();
      // A plain answer with no rule is the model saying no rule can do this: pass its reason on.
      if (said && nudged) return { ok: false, steps, notes, reason: said.slice(0, 600) };
      if (said && !nudged && /\b(cannot|can't|no rule|not possible)\b/i.test(said)) return { ok: false, steps, notes, reason: said.slice(0, 600) };
      if (nudged) return { ok: false, steps, notes, reason: "the interpreter stopped without proposing a rule" };
      nudged = true;
      messages.push({ role: "user", content: "Please continue: check a draft with preview_rule and propose it with propose_rule, or say why no rule can do this." });
      continue;
    }
    const results: ToolResult[] = [];
    let accepted: InterpreterResult | null = null;
    for (const call of calls) {
      steps++;
      const input = (call.input ?? {}) as Record<string, unknown>;
      let content: string;
      let isError = false;
      if (steps > stepLimit) {
        content = "step limit reached";
        isError = true;
      } else if (call.name === "show_rows") {
        const q = String(input.contains ?? "").toLowerCase();
        const start = Math.max(0, Number(input.start ?? 0) || 0);
        const hits = q ? o.rows.filter((r) => Object.values(r.cells).some((v) => v?.toLowerCase().includes(q))) : o.rows;
        notes.push(`show_rows${q ? ` "${maskText(q)}"` : ""} from ${start}: ${hits.length} rows`);
        content = hits.length ? hits.slice(start, start + 30).map(fmtRow).join("\n") + (hits.length > start + 30 ? `\n… ${hits.length - start - 30} more` : "") : "no rows match";
      } else if (call.name === "preview_rule" || call.name === "propose_rule") {
        const { proposal, error } = parse(input);
        if (!proposal) {
          isError = true;
          content = error ?? "invalid rule";
          notes.push(`${call.name}: ${maskText(content)}`);
        } else {
          try {
            const p = await o.preview(proposal);
            notes.push(`${call.name}: ${p.changes.length} changes, failed checks ${p.failedBefore.length} → ${p.failedAfter.length}, harmed ${p.replay.harmed} of ${p.replay.documents} approved`);
            if (call.name === "propose_rule") {
              if (!p.changes.length) { isError = true; content = "not accepted: the rule changes nothing on this document"; }
              else if (p.replay.harmed) { isError = true; content = `not accepted: it would change ${p.replay.harmed} approved value(s) that were right; narrow the condition`; }
              else if (p.failedAfter.length > p.failedBefore.length) { isError = true; content = "not accepted: it makes this document's checks worse"; }
              else {
                content = "accepted";
                const explanation = typeof input.explanation === "string" ? input.explanation.slice(0, 600) : undefined;
                accepted = { ok: true, proposal, preview: p, explanation, steps, notes };
              }
            } else {
              content = JSON.stringify({
                changes: p.changes.slice(0, 15).map((c) => maskText(c.description)),
                failed_checks_before: p.failedBefore.length, failed_checks_after: p.failedAfter.slice(0, 6).map(maskText),
                replay: p.replay,
              });
            }
          } catch (e) {
            isError = true;
            content = (e as Error).message;
            notes.push(`${call.name}: ${maskText(content)}`);
          }
        }
      } else {
        isError = true;
        content = `unknown tool ${call.name}`;
      }
      results.push({ type: "tool_result", tool_use_id: call.id, content, is_error: isError || undefined });
    }
    if (accepted) return accepted;
    messages.push({ role: "user", content: results });
  }
  return { ok: false, steps, notes, reason: `no rule was accepted within ${stepLimit} tool calls` };
}
