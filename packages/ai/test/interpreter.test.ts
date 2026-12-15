import { describe, expect, it } from "vitest";
import {
  bankStatement, extractDocument, inject, ruleSchema, syntheticProfile, syntheticStatement, type RuleProposal,
} from "@verixel/core";
import { AiGateway, interpretInstruction, ScriptedProvider, type InterpreterRow, type ModelCallLog, type RulePreviewSummary } from "../src/index.js";

const toolUse = (name: string, input: unknown, n: number) => ({ type: "tool_use" as const, id: `call_${n}`, name, input, caller: undefined } as never);
const text = (t: string) => ({ type: "text" as const, text: t, citations: null } as never);
const columns = Object.keys(bankStatement.table!.columns);

/** A statement with one row's debit and credit swapped, and a preview that runs the real reader. */
function setup() {
  const { model } = syntheticStatement({ rows: 14, rowsPerPage: 8, seed: 71 });
  const first = extractDocument(model, [syntheticProfile], bankStatement);
  if (first.outcome !== "read") throw new Error(first.outcome);
  const n = first.doc.rows.findIndex((r) => r.debit?.value);
  const { model: bad } = inject(model, { kind: "swap_columns", nth: n });
  const broken = extractDocument(bad, [syntheticProfile], bankStatement);
  if (broken.outcome !== "read") throw new Error(broken.outcome);
  const rows: InterpreterRow[] = broken.doc.rows.map((r, i) => ({ n: i, cells: Object.fromEntries(columns.map((c) => [c, r[c]?.raw ?? null])) }));
  const failed = (run: typeof broken) => run.results.filter((x) => x.outcome === "failed").map((x) => x.message ?? x.checkId);
  const previews: RuleProposal[] = [];
  const preview = async (p: RuleProposal): Promise<RulePreviewSummary> => {
    previews.push(p);
    const rule = ruleSchema.parse({ id: "proposed", documentType: "bank_statement", scope: { issuer: "Synthetic Bank", layoutVersion: 1 }, condition: p.condition, action: p.action });
    const after = extractDocument(bad, [syntheticProfile], bankStatement, undefined, undefined, [rule]);
    if (after.outcome !== "read") throw new Error(after.outcome);
    return {
      changes: after.ruleChanges.map((c) => ({ row: c.row, description: c.description })),
      failedBefore: failed(broken), failedAfter: failed(after),
      replay: { documents: 3, harmed: p.action.kind === "skip_row" ? 2 : 0, fixed: 0 },
    };
  };
  return { rows, n, preview, previews, narration: first.doc.rows[n]!.narration!.raw!, date: first.doc.rows[n]!.date!.raw! };
}

function gateway(provider: ScriptedProvider, calls: ModelCallLog[] = []) {
  return new AiGateway({ provider, dailyCapUsd: 20, spentToday: async () => 0, log: async (c) => { calls.push(c); } });
}

describe("instruction interpreter", () => {
  it("turns words into a structured rule that code previews; the model never types a value", async () => {
    const s = setup();
    const cond = { all: [{ field: "narration", op: "equals", value: s.narration }, { field: "date", op: "equals", value: s.date }] };
    const provider = new ScriptedProvider((_req, i) => [
      toolUse("show_rows", { contains: s.narration.slice(0, 8) }, i * 10),
      toolUse("preview_rule", { condition: cond, action: { kind: "swap_values", a: "debit", b: "credit" } }, i * 10 + 1),
      ...(i === 1 ? [toolUse("propose_rule", { condition: cond, action: { kind: "swap_values", a: "debit", b: "credit" }, explanation: "This row's amount is in the wrong column." }, 99)] : []),
    ].slice(i === 0 ? 0 : 2));
    const calls: ModelCallLog[] = [];
    const r = await interpretInstruction({
      gateway: gateway(provider, calls), instruction: `the ${s.narration} row is a credit, not a debit`,
      columns, rows: s.rows, issuer: "Synthetic Bank", preview: s.preview,
    });
    expect(r.ok).toBe(true);
    expect(r.proposal).toMatchObject({ action: { kind: "swap_values" }, allLayouts: false, instruction: expect.stringContaining("credit") });
    expect(r.preview!.changes).toHaveLength(1);
    expect(r.preview!.failedAfter.length).toBeLessThan(r.preview!.failedBefore.length);
    expect(r.explanation).toContain("wrong column");
    expect(calls.every((c) => c.purpose === "interpreter")).toBe(true);
    // The first message shows the rows; the preview result went back to the model.
    expect(JSON.stringify(provider.requests[1]!.messages)).toContain("failed_checks_after");
  });

  it("refuses conditions on text that is not on the page, unknown columns, and actions outside the list", async () => {
    const s = setup();
    const seen: string[] = [];
    const provider = new ScriptedProvider((req, i) => {
      const last = req.messages.at(-1)!;
      if (Array.isArray(last.content)) for (const b of last.content) if (b.type === "tool_result") seen.push(String(b.content));
      if (i === 0) return [
        toolUse("propose_rule", { condition: { field: "narration", op: "contains", value: "NOT ON THIS PAGE" }, action: { kind: "skip_row" }, explanation: "x" }, 1),
        toolUse("propose_rule", { condition: { field: "remarks", op: "is_empty" }, action: { kind: "skip_row" }, explanation: "x" }, 2),
        toolUse("propose_rule", { condition: { field: "narration", op: "is_empty" }, action: { kind: "set_value", field: "debit", value: "100" }, explanation: "x" }, 3),
      ];
      return [text("No rule can type a value, so I cannot do this.")];
    });
    const r = await interpretInstruction({ gateway: gateway(provider), instruction: "set the debit to 100", columns, rows: s.rows, issuer: "Synthetic Bank", preview: s.preview });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("No rule can type a value");
    expect(seen[0]).toContain("not on this document");
    expect(seen[1]).toContain('unknown column "remarks"');
    expect(seen[2]).toMatch(/action/);
    expect(s.previews).toHaveLength(0);
  });

  it("does not accept a rule that harms approved documents or changes nothing, and stops at the step limit", async () => {
    const s = setup();
    const results: string[] = [];
    const provider = new ScriptedProvider((req, i) => {
      const last = req.messages.at(-1)!;
      if (Array.isArray(last.content)) for (const b of last.content) if (b.type === "tool_result") results.push(String(b.content));
      return i % 2 === 0
        ? [toolUse("propose_rule", { condition: { field: "narration", op: "contains", value: "ATM" }, action: { kind: "skip_row" }, explanation: "x" }, i)]
        : [toolUse("propose_rule", { condition: { all: [{ field: "narration", op: "equals", value: s.narration }, { field: "balance", op: "is_empty" }] }, action: { kind: "clear_value", field: "balance" }, explanation: "x" }, i)];
    });
    const r = await interpretInstruction({ gateway: gateway(provider), instruction: "drop the ATM rows", columns, rows: s.rows, issuer: "Synthetic Bank", preview: s.preview, stepLimit: 3 });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("within 3 tool calls");
    expect(results[0]).toContain("approved value(s) that were right");
    expect(results[1]).toContain("changes nothing");
  });
});

describe("masking in the gateway", () => {
  it("masks sensitive values in everything sent, and leaves the model's own turns alone", async () => {
    const provider = new ScriptedProvider(() => [text("done")]);
    const sensitive = [{ field: "account_holder", text: "Asha Rao" }];
    await gateway(provider).call({ purpose: "test", promptVersion: "t", sensitive }, {
      system: "statement of ASHA RAO, a/c 000012345678", tools: [],
      messages: [
        { role: "user", content: "rows for Asha Rao" },
        { role: "assistant", content: [{ type: "text", text: "Asha Rao", citations: null } as never] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: "row 1: NEFT asha rao 000012345678" }] },
      ],
    });
    const sent = provider.requests[0]!;
    expect(sent.system).toBe("statement of [account_holder], a/c XXXXXXXX5678");
    expect(sent.messages[0]!.content).toBe("rows for [account_holder]");
    expect(JSON.stringify(sent.messages[1]!.content)).toContain("Asha Rao");
    expect(JSON.stringify(sent.messages[2]!.content)).toContain("row 1: NEFT [account_holder] XXXXXXXX5678");
  });
});
