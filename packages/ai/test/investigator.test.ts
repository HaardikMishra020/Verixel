import { describe, expect, it } from "vitest";
import {
  bankStatement, extractDocument, linesOf, scoreDocument, syntheticStatement, toExtractionOutput, type DocumentModel,
} from "@verixel/core";
import {
  AiGateway, costUsd, GroqProvider, investigateLayout, knownLabelsText, maskText, ScriptedProvider, SpendCapError, toGroqMessages,
  type ModelCallLog,
} from "../src/index.js";

/** A synthetic statement from a bank no profile knows: renamed, with different column labels. */
function otherBank(seed = 41) {
  const { model, known } = syntheticStatement({ rows: 14, rowsPerPage: 8, seed });
  const swap: Record<string, string> = { Synthetic: "Other", Withdrawal: "Debits", Deposit: "Credits" };
  for (const p of model.pages) for (const e of p.elements) {
    for (const [a, b] of Object.entries(swap)) e.text = e.text.replace(a, b);
  }
  return { model, known };
}

/** The word IDs a careful model would point at, found the way it would: by reading the lines. */
function wordIds(model: DocumentModel, ...texts: string[]) {
  const lines = linesOf(model);
  for (const l of lines) {
    for (let i = 0; i < l.tokens.length; i++) {
      if (texts.every((t, j) => l.tokens[i + j]?.text === t)) return texts.map((_, j) => l.tokens[i + j]!.id);
    }
  }
  throw new Error(`no ${texts.join(" ")}`);
}
const lineId = (model: DocumentModel, starts: string) => linesOf(model).find((l) => l.text.startsWith(starts))!.id;

function draftFor(model: DocumentModel) {
  return {
    issuer_word_ids: wordIds(model, "Other", "Bank", "Ltd"),
    columns: {
      date: wordIds(model, "Date"), narration: wordIds(model, "Narration"),
      debit: wordIds(model, "Debits"), credit: wordIds(model, "Credits"), balance: [linesOf(model).find((l) => l.text.startsWith("Date"))!.tokens.at(-1)!.id],
    },
    fields: {
      account_number: wordIds(model, "Account", "No:"), ifsc: wordIds(model, "IFSC:"),
      period_from: wordIds(model, "Statement", "Period:"), period_to: wordIds(model, "Statement", "Period:"),
      opening_balance: wordIds(model, "Opening", "Balance:"), closing_balance: wordIds(model, "Closing", "Balance:"),
    },
    skip_line_ids: [lineId(model, "Page Total")],
    end_line_ids: [lineId(model, "Closing Balance")],
    notes: "separate debit and credit columns",
  };
}

function gateway(provider: ScriptedProvider, calls: ModelCallLog[] = [], spent = 0, cap = 20) {
  return new AiGateway({ provider, dailyCapUsd: cap, spentToday: async () => spent, log: async (c) => { calls.push(c); } });
}

const toolUse = (name: string, input: unknown, n: number) => ({ type: "tool_use" as const, id: `call_${n}`, name, input, caller: undefined } as never);

describe("new-layout investigator", () => {
  it("maps an unknown bank's layout by element IDs; code reads it with no wrong values", async () => {
    const { model, known } = otherBank();
    expect(extractDocument(model, [], bankStatement).outcome).toBe("new_layout");
    const draft = draftFor(model);
    const provider = new ScriptedProvider((_req, n) => [
      [toolUse("find_text", { text: "Balance" }, n)],
      [toolUse("try_layout", { ...draft, fields: { ...draft.fields, closing_balance: [] } }, n)],
      [toolUse("try_layout", draft, n)],
      [toolUse("submit_layout", draft, n)],
    ][n]!);
    const calls: ModelCallLog[] = [];
    const r = await investigateLayout({ gateway: gateway(provider, calls), model, def: bankStatement, documentId: null });
    expect(r.ok).toBe(true);
    expect(r.steps).toBe(4);
    expect(r.profile).toMatchObject({ state: "candidate", source: "investigator", issuer: "Other Bank Ltd" });
    expect(r.mapping?.columns.debit).toBe("Debits");

    // The second statement of the same layout reads with the saved profile alone: no AI call.
    const second = otherBank(42);
    const run = extractDocument(second.model, [r.profile!], bankStatement);
    expect(run.outcome).toBe("read");
    if (run.outcome !== "read") return;
    const s = scoreDocument(second.known, toExtractionOutput(second.known.id, run.doc, run.statuses));
    expect(s).toMatchObject({ wrong: 0, rowsFound: second.known.rows.length });
    expect(run.summary.verified).toBe(0); // candidate: nothing Verified yet

    // The first try (closing balance not mapped) showed the failure in words: that is how the model fixes it.
    const firstTry = JSON.parse(String((provider.requests[2]!.messages.at(-1)!.content as { content: string }[])[0]!.content));
    expect(firstTry.failed_checks.join(" ")).toMatch(/closing_balance is missing/);
    // One log row per model call, with cost.
    expect(calls).toHaveLength(4);
    expect(calls[0]).toMatchObject({ purpose: "investigator", promptVersion: "investigator-v1", error: null });
    void known;
  });

  it("never sends the full account number to the model", async () => {
    const { model } = otherBank();
    const provider = new ScriptedProvider((_req, n) => [toolUse("find_text", { text: "Account" }, n)]);
    await investigateLayout({ gateway: gateway(provider), model, def: bankStatement, stepLimit: 2 });
    const sent = JSON.stringify(provider.requests);
    expect(sent).not.toContain("000012345678");
    expect(sent).toContain("XXXXXXXX5678");
  });

  it("stops at the step limit, and rejects IDs that are not on the page", async () => {
    const { model } = otherBank();
    const provider = new ScriptedProvider((_req, n) => [toolUse("submit_layout", { issuer_word_ids: ["p9-w9999"], columns: { date: ["p1-w0001"] } }, n)]);
    const r = await investigateLayout({ gateway: gateway(provider), model, def: bankStatement, stepLimit: 3 });
    expect(r).toMatchObject({ ok: false, steps: 3 });
    expect(r.reason).toMatch(/3 tool calls/);
    expect(r.notes.join(" ")).toMatch(/unknown word IDs p9-w9999/);
  });

  it("gives up after a turn with no tool call and a reminder", async () => {
    const { model } = otherBank();
    const provider = new ScriptedProvider(() => [{ type: "text", text: "I am not sure.", citations: null } as never]);
    const r = await investigateLayout({ gateway: gateway(provider), model, def: bankStatement });
    expect(r).toMatchObject({ ok: false, steps: 0 });
    expect(provider.requests).toHaveLength(2);
  });
});

describe("gateway", () => {
  it("refuses calls once the daily cap is spent, and logs nothing for them", async () => {
    const calls: ModelCallLog[] = [];
    const g = gateway(new ScriptedProvider(() => []), calls, 20.01, 20);
    await expect(g.call({ purpose: "investigator", promptVersion: "v" }, { system: "", messages: [], tools: [] })).rejects.toBeInstanceOf(SpendCapError);
    expect(calls).toHaveLength(0);
  });

  it("prices calls by the model that answered", () => {
    expect(costUsd("claude-opus-5-5", { input: 1_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo(6);
    expect(costUsd("unknown-model", { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo(10);
  });

  it("masks account-like numbers but not amounts", () => {
    expect(maskText("A/c 0001 2345 6789 bal 1,23,456.78")).toBe("A/c XXXX XXXX 6789 bal 1,23,456.78");
    expect(maskText("mail a.b@x.co")).toBe("mail [email]");
  });
});

/** A stand-in for the Groq client: records each request and answers with scripted chat completions. */
function fakeGroq(turns: { content?: string | null; calls?: { name: string; args: string }[] }[]) {
  const requests: any[] = [];
  const client = {
    chat: {
      completions: {
        create: async (params: any) => {
          requests.push(structuredClone(params));
          const t = turns[requests.length - 1] ?? { content: "done" };
          const tool_calls = t.calls?.map((c, i) => ({ id: `tc_${requests.length}_${i}`, type: "function", function: { name: c.name, arguments: c.args } }));
          return {
            id: "x", object: "chat.completion", created: 0, model: "openai/gpt-oss-120b",
            choices: [{ index: 0, finish_reason: tool_calls?.length ? "tool_calls" : "stop", logprobs: null,
                        message: { role: "assistant", content: t.content ?? null, tool_calls } }],
            usage: { prompt_tokens: 1200, completion_tokens: 150, total_tokens: 1350 },
          };
        },
      },
    },
  };
  return { client: client as any, requests };
}

describe("Groq provider", () => {
  it("runs the investigator unchanged on Groq: same tools, same by-reference answer", async () => {
    const { model } = otherBank();
    const draft = draftFor(model);
    const fake = fakeGroq([
      { content: "Checking the draft.", calls: [{ name: "try_layout", args: JSON.stringify(draft) }] },
      { calls: [{ name: "submit_layout", args: JSON.stringify(draft) }] },
    ]);
    const calls: ModelCallLog[] = [];
    const g = new AiGateway({ provider: new GroqProvider("openai/gpt-oss-120b", fake.client), dailyCapUsd: 20,
      spentToday: async () => 0, log: async (c) => { calls.push(c); }, prices: { "openai/gpt-oss-120b": [0.15, 0.6] } });
    const r = await investigateLayout({ gateway: g, model, def: bankStatement });
    expect(r.ok).toBe(true);
    expect(r.profile?.issuer).toBe("Other Bank Ltd");

    // The first request: system prompt, the page lines (masked), and the four tools as functions.
    const first = fake.requests[0];
    expect(first.model).toBe("openai/gpt-oss-120b");
    expect(first.messages[0].role).toBe("system");
    expect(first.tools.map((t: any) => t.function.name)).toEqual(["find_text", "list_lines", "try_layout", "submit_layout"]);
    expect(JSON.stringify(first)).not.toContain("000012345678");
    // The second: the assistant's tool call, then the result as a tool message tied to its call ID.
    const second = fake.requests[1].messages;
    const asst = second.find((m: any) => m.role === "assistant");
    expect(asst.tool_calls[0].function.name).toBe("try_layout");
    const tool = second.find((m: any) => m.role === "tool");
    expect(tool.tool_call_id).toBe(asst.tool_calls[0].id);
    expect(JSON.parse(tool.content).rows).toBe(14);
    // Logged with Groq's token counts and the price from settings.
    expect(calls[0]).toMatchObject({ provider: "groq", model: "openai/gpt-oss-120b", inputTokens: 1200, outputTokens: 150 });
    expect(calls[0]!.costUsd).toBeCloseTo((1200 * 0.15 + 150 * 0.6) / 1e6);
  });

  it("sends broken tool arguments back as an error the model can fix", async () => {
    const { model } = otherBank();
    const fake = fakeGroq([{ calls: [{ name: "submit_layout", args: "{not json" }] }, { content: "giving up" }, { content: "still" }]);
    const g = new AiGateway({ provider: new GroqProvider("m", fake.client), dailyCapUsd: 20, spentToday: async () => 0, log: async () => {} });
    const r = await investigateLayout({ gateway: g, model, def: bankStatement });
    expect(r.ok).toBe(false);
    const tool = fake.requests[1].messages.find((m: any) => m.role === "tool");
    expect(tool.content).toMatch(/^ERROR: .*issuer_word_ids/);
  });

  it("translates Claude-style turns: thinking dropped, text and tool calls kept, results in order", () => {
    const out = toGroqMessages({
      system: "sys", tools: [],
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: [
          { type: "thinking", thinking: "", signature: "s" },
          { type: "text", text: "Looking." },
          { type: "tool_use", id: "a", name: "find_text", input: { text: "Date" } },
          { type: "tool_use", id: "b", name: "list_lines", input: { page: 1 } },
        ] },
        { role: "user", content: [
          { type: "tool_result", tool_use_id: "a", content: "p1-l001 ..." },
          { type: "tool_result", tool_use_id: "b", content: "no page 9", is_error: true },
        ] },
      ],
    });
    expect(out.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "tool"]);
    expect(out[2]).toMatchObject({ content: "Looking.", tool_calls: [{ id: "a" }, { id: "b" }] });
    expect(out[4]).toMatchObject({ tool_call_id: "b", content: "ERROR: no page 9" });
  });
});

describe("known labels as hints", () => {
  it("go into the first message, masked, and say they are only hints", async () => {
    const { model } = otherBank();
    const draft = draftFor(model);
    const p = new ScriptedProvider((_req, n) => [toolUse("submit_layout", draft, n)]);
    const g = new AiGateway({ provider: p, dailyCapUsd: 20, spentToday: async () => 0, log: async () => {} });
    const knownLabels = [
      { kind: "column" as const, field: "debit", label: "Debits", state: "trusted" as const, layouts: 2, page: 1, lineId: "p1-l009" },
      { kind: "field" as const, field: "account_number", label: "Acct 123456789012", state: "candidate" as const, layouts: 1, page: 1, lineId: "p1-l002" },
    ];
    await investigateLayout({ gateway: g, model, def: bankStatement, knownLabels });
    const first = String(p.requests[0]!.messages[0]!.content);
    expect(first).toContain('column debit: "Debits" on line p1-l009 (trusted, used by 2 layouts)');
    expect(first).toContain("They are hints");
    expect(first).not.toContain("123456789012");
    expect(knownLabelsText([])).toBe("");
  });
});
