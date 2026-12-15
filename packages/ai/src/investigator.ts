import type Anthropic from "@anthropic-ai/sdk";
import {
  extractDocument, linesOf, profileFromMapping, toExtractionOutput,
  type DocumentModel, type DocumentTypeDefinition, type LayoutMapping, type LayoutProfile, type Line,
  type LabelFound,
} from "@verixel/core";
import { z } from "zod";
import type { AiGateway } from "./gateway.js";
import { maskText } from "@verixel/core";

/**
 * The new-layout investigator (build plan step 6). When no saved layout profile fits a document,
 * it proposes one. It reads only: it can search the page text, list lines, and try a draft layout
 * to see what code reads with it and which checks fail. It answers by reference: every label is a
 * list of element IDs that code resolves to the words on the page, so the model never types a
 * value. Code turns the answer into a candidate profile; nothing it proposes is trusted.
 */

export const INVESTIGATOR_PROMPT_VERSION = "investigator-v1";

type Tool = Anthropic.Beta.BetaTool;
type MessageParam = Anthropic.Beta.BetaMessageParam;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;

const ids = z.array(z.string()).max(12);
export const draftSchema = z.object({
  issuer_word_ids: ids.min(1),
  identify_word_ids: ids.optional(),
  columns: z.record(z.string(), ids),
  fields: z.record(z.string(), ids).default({}),
  skip_line_ids: z.array(z.string()).max(20).default([]),
  end_line_ids: z.array(z.string()).max(20).default([]),
  notes: z.string().max(2000).optional(),
});
export type LayoutDraft = z.infer<typeof draftSchema>;

const draftJsonSchema = {
  type: "object",
  properties: {
    issuer_word_ids: { type: "array", items: { type: "string" }, description: "Word IDs of the bank's name as printed, e.g. on the first line." },
    identify_word_ids: { type: "array", items: { type: "string" }, description: "Word IDs of text that appears on every statement of this layout and names the bank. Defaults to the issuer words." },
    columns: {
      type: "object",
      description: "For each table column you found: the word IDs of its header label, on the table header line. Keys are column names from the definition, plus 'amount' (one column for both directions) and 'type' (a DR/CR column next to it).",
      additionalProperties: { type: "array", items: { type: "string" } },
    },
    fields: {
      type: "object",
      description: "For each statement field: the word IDs of the label printed before its value on the same line (not the value itself).",
      additionalProperties: { type: "array", items: { type: "string" } },
    },
    skip_line_ids: { type: "array", items: { type: "string" }, description: "Line IDs of lines inside the table that are not transactions (page totals, carried-forward lines). Each line's leading words become the rule." },
    end_line_ids: { type: "array", items: { type: "string" }, description: "Line IDs of lines that end the table (e.g. the closing balance line)." },
    notes: { type: "string", description: "Anything a reviewer should know about this layout." },
  },
  required: ["issuer_word_ids", "columns"],
} as const;

export const INVESTIGATOR_TOOLS: Tool[] = [
  {
    name: "find_text",
    description: "Find lines containing a piece of text (case-insensitive). Returns up to 25 lines with their line ID and each word's ID and x position.",
    input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
  {
    name: "list_lines",
    description: "List lines of one page in reading order, with line IDs and each word's ID and x position. Use start (0-based line index) to page through; at most 40 lines per call.",
    input_schema: { type: "object", properties: { page: { type: "integer" }, start: { type: "integer" } }, required: ["page"] },
  },
  {
    name: "try_layout",
    description: "Read the whole document with a draft layout, without saving it. Returns how many rows were read, the status counts, every failed check in words, the header fields read and the first rows. Use it to check and fix a draft before submitting.",
    input_schema: draftJsonSchema as unknown as Tool["input_schema"],
  },
  {
    name: "submit_layout",
    description: "Submit the final draft layout. It is accepted only if code finds the table header with it. After it is accepted, stop.",
    input_schema: draftJsonSchema as unknown as Tool["input_schema"],
  },
];

export function investigatorSystem(def: DocumentTypeDefinition): string {
  const fields = Object.entries(def.fields).map(([k, f]) => {
    const spec = f as { type: string; required?: boolean; describe?: string; hint?: string };
    return `- ${k} (${spec.type}${spec.required ? ", required" : ""})${spec.describe ? `: ${spec.describe}` : ""}${spec.hint ? ` (${spec.hint})` : ""}`;
  }).join("\n");
  const columns = Object.keys(def.table?.columns ?? {}).join(", ");
  return `You map the layout of a document so that code can read it. The document type is "${def.name}".

Statement fields:
${fields}

Table columns: ${columns}. A table either has separate debit and credit columns, or one amount column (optionally with a DR/CR type column).

How you work:
- The page text is given as lines. Each line has an ID (like p1-l004) and each word an ID (like p1-w0031) and an x position.
- Find the table header line and name each column by the word IDs of its header label. Find each statement field by the word IDs of its label (the words before the value on the same line). If one label holds two values (e.g. "Statement Period: 01/04/2024 to 30/04/2024"), give the same label words for both period_from and period_to.
- Mark lines inside the table that are not transactions (page totals, "carried forward") with skip_line_ids, and the line that ends the table (e.g. the closing balance) with end_line_ids.
- Answer only with IDs from the page. Never type a value, a label or a name yourself: code reads the words you point at.
- Call try_layout to see what code reads with your draft and which checks fail. Fix the draft until no check fails, if you can; a failing check may also mean the page itself is inconsistent, so say so in notes rather than forcing it.
- Then call submit_layout once. You have a limited number of tool calls; do not explore more than you need.
- Some digits are masked with X; that is expected and does not affect the reading.`;
}

function fmtLine(l: Line): string {
  const words = l.tokens.map((t) => `[${t.id} ${maskText(t.text)}${t.x0 != null ? ` @${Math.round(t.x0)}` : t.col != null ? ` c${t.col}` : ""}]`).join(" ");
  return `${l.id} (page ${l.page}): ${words}`;
}

export interface InvestigatorResult {
  ok: boolean;
  profile?: LayoutProfile;
  mapping?: LayoutMapping;
  draft?: LayoutDraft;
  steps: number;
  /** What happened, for the reviewer: the investigator's own notes and the trail of tool calls. */
  notes: string[];
  reason?: string;
}

export interface InvestigatorOptions {
  gateway: AiGateway;
  model: DocumentModel;
  def: DocumentTypeDefinition;
  documentId?: string | null;
  stepLimit?: number;
  profileId?: string;
  /** Labels learned from other layouts that occur on this document: hints, which try_layout still checks. */
  knownLabels?: LabelFound[];
}

/** Learned labels found on the page, for the first message. Hints only: the draft is still checked. */
export function knownLabelsText(found: LabelFound[]): string {
  if (!found.length) return "";
  const rows = found.map((f) =>
    `- ${f.kind} ${f.field}: "${maskText(f.label)}" on line ${f.lineId} (${f.state}, used by ${f.layouts} layout${f.layouts === 1 ? "" : "s"})`);
  return `Labels that other layouts used for these fields also occur on this page. They are hints: check them with try_layout.
${rows.join("\n")}

`;
}

export async function investigateLayout(o: InvestigatorOptions): Promise<InvestigatorResult> {
  const lines = linesOf(o.model);
  const words = new Map(lines.flatMap((l) => l.tokens.map((t) => [t.id, { ...t, line: l }] as const)));
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const stepLimit = o.stepLimit ?? 12;
  const notes: string[] = [];

  /** Element IDs → a mapping code can apply. Every string in it comes from the page. */
  function resolve(input: unknown): { mapping?: LayoutMapping; errors: string[]; draft?: LayoutDraft } {
    const parsed = draftSchema.safeParse(input);
    if (!parsed.success) return { errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
    const d = parsed.data;
    const errors: string[] = [];
    const text = (list: string[], what: string) => {
      const ws = list.map((id) => words.get(id));
      const missing = list.filter((_, i) => !ws[i]);
      if (missing.length) { errors.push(`${what}: unknown word IDs ${missing.join(", ")}`); return ""; }
      const sorted = ws.map((w) => w!).sort((a, b) =>
        a.line.page - b.line.page || lines.indexOf(a.line) - lines.indexOf(b.line) || (a.x0 ?? a.col ?? 0) - (b.x0 ?? b.col ?? 0));
      return sorted.map((w) => w.text).join(" ");
    };
    const leadingWords = (lineIds: string[], what: string) => lineIds.map((id) => {
      const l = lineById.get(id);
      if (!l) { errors.push(`${what}: unknown line ID ${id}`); return ""; }
      const lead: string[] = [];
      for (const t of l.tokens) { if (/\d/.test(t.text)) break; lead.push(t.text); }
      if (!lead.length) errors.push(`${what}: line ${id} starts with a number, so it can't be matched by its words`);
      return lead.join(" ");
    }).filter(Boolean);

    const mapping: LayoutMapping = {
      issuer: text(d.issuer_word_ids, "issuer"),
      identifyText: d.identify_word_ids?.length ? text(d.identify_word_ids, "identify") : undefined,
      columns: Object.fromEntries(Object.entries(d.columns).map(([k, v]) => [k, text(v, `column ${k}`)])),
      header: Object.fromEntries(Object.entries(d.fields).filter(([, v]) => v.length).map(([k, v]) => [k, text(v, `field ${k}`)])),
      skipLinesStarting: leadingWords(d.skip_line_ids, "skip"),
      endLinesStarting: leadingWords(d.end_line_ids, "end"),
    };
    return { mapping, errors, draft: d };
  }

  function build(mapping: LayoutMapping) {
    return profileFromMapping(mapping, o.def, {
      id: o.profileId ?? `${mapping.issuer.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-investigated`,
      source: "investigator",
    });
  }

  function tryLayout(input: unknown) {
    const r = resolve(input);
    if (!r.mapping || r.errors.length) return { error: r.errors.join("; ") };
    const built = build(r.mapping);
    if (!built.ok) return { error: built.errors.join("; ") };
    const run = extractDocument(o.model, [], o.def, undefined, built.profile);
    if (run.outcome !== "read") return { error: run.reason };
    const out = toExtractionOutput("draft", run.doc, run.statuses);
    return {
      header_found: run.fingerprint !== null,
      rows: run.doc.rows.length,
      statuses: run.summary,
      failed_checks: run.results.filter((x) => x.outcome === "failed").slice(0, 12)
        .map((x) => `${x.checkId}: ${maskText(x.message ?? "")} [${x.covers.slice(0, 3).join(", ")}]`),
      fields_read: Object.fromEntries(Object.entries(out.fields).map(([k, v]) => [k, v.value == null ? null : maskText(String(v.value))])),
      first_rows: out.rows.slice(0, 4).map((row) => Object.fromEntries(Object.entries(row).filter(([, v]) => v.value != null).map(([k, v]) => [k, maskText(String(v.value))]))),
      reader_notes: run.notes.slice(0, 8).map(maskText),
      profile: built.profile,
      mapping: r.mapping,
      draft: r.draft,
    };
  }

  const firstPage = lines.filter((l) => l.page === o.model.pages[0]?.number);
  const intro = `The document has ${o.model.pages.length} page(s) (${o.model.kind}). Here are the first ${Math.min(45, firstPage.length)} lines of page ${o.model.pages[0]?.number ?? 1}:

${firstPage.slice(0, 45).map(fmtLine).join("\n")}

${knownLabelsText(o.knownLabels ?? [])}Map its layout, check it with try_layout, then submit it with submit_layout.`;
  const messages: MessageParam[] = [{ role: "user", content: intro }];
  const system = investigatorSystem(o.def);

  let steps = 0;
  let nudged = false;
  while (steps < stepLimit) {
    const res = await o.gateway.call(
      { purpose: "investigator", promptVersion: INVESTIGATOR_PROMPT_VERSION, documentId: o.documentId },
      { system, messages, tools: INVESTIGATOR_TOOLS, effort: "high" },
    );
    // Thinking blocks and all: the assistant turn goes back unchanged.
    messages.push({ role: "assistant", content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
    if (res.stopReason === "refusal") return { ok: false, steps, notes, reason: "the model declined this document" };
    const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (!calls.length) {
      if (nudged) return { ok: false, steps, notes, reason: "the investigator stopped without submitting a layout" };
      nudged = true;
      messages.push({ role: "user", content: "Please continue: check your draft with try_layout and submit it with submit_layout." });
      continue;
    }

    const results: ToolResult[] = [];
    let accepted: InvestigatorResult | null = null;
    for (const call of calls) {
      steps++;
      const input = call.input as Record<string, unknown>;
      let content: string;
      let isError = false;
      if (steps > stepLimit) {
        content = "step limit reached";
        isError = true;
      } else if (call.name === "find_text") {
        const q = String(input.text ?? "").toLowerCase();
        const hits = q ? lines.filter((l) => l.text.toLowerCase().includes(q)).slice(0, 25) : [];
        notes.push(`find_text "${maskText(q)}": ${hits.length} lines`);
        content = hits.length ? hits.map(fmtLine).join("\n") : "no line contains that text";
      } else if (call.name === "list_lines") {
        const page = Number(input.page);
        const start = Math.max(0, Number(input.start ?? 0) || 0);
        const pageLines = lines.filter((l) => l.page === page);
        notes.push(`list_lines page ${page} from ${start}`);
        content = pageLines.length
          ? pageLines.slice(start, start + 40).map(fmtLine).join("\n") + (pageLines.length > start + 40 ? `\n… ${pageLines.length - start - 40} more lines` : "")
          : `no page ${page}`;
      } else if (call.name === "try_layout" || call.name === "submit_layout") {
        const r = tryLayout(input);
        if ("error" in r) {
          isError = true;
          content = r.error ?? "the draft could not be read";
          notes.push(`${call.name}: ${maskText(content)}`);
        } else {
          const { profile, mapping, draft, ...shown } = r;
          notes.push(`${call.name}: ${r.rows} rows, ${r.failed_checks.length} failed checks`);
          if (call.name === "submit_layout") {
            if (!r.header_found) {
              isError = true;
              content = "not accepted: code did not find the table header with these column labels";
            } else {
              content = "accepted";
              if (draft?.notes) notes.push(`investigator: ${draft.notes}`);
              accepted = { ok: true, profile, mapping, draft, steps, notes };
            }
          } else {
            content = JSON.stringify(shown);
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
  return { ok: false, steps, notes, reason: `no layout was accepted within ${stepLimit} tool calls` };
}
