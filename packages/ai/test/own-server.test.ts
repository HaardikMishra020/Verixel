import { describe, expect, it } from "vitest";
import { OwnServerProvider } from "../src/index.js";

describe("the own-server provider (OpenAI-compatible, e.g. vLLM)", () => {
  it("sends chat completions with tools and reads a tool call back", async () => {
    const calls: { url: string; body: any; headers: any }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), headers: init.headers });
      return new Response(JSON.stringify({
        model: "qwen-vl", choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null,
          tool_calls: [{ id: "c1", type: "function", function: { name: "propose_layout", arguments: "{\"a\":1}" } }] } }],
        usage: { prompt_tokens: 120, completion_tokens: 30 },
      }), { status: 200 });
    }) as unknown as typeof fetch;
    const p = new OwnServerProvider("qwen-vl", "http://gpu:8000/v1/", "secret", fake);
    const r = await p.send({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [{ name: "propose_layout", description: "d", input_schema: { type: "object" } }] } as never);
    expect(calls[0]!.url).toBe("http://gpu:8000/v1/chat/completions");
    expect(calls[0]!.headers.authorization).toBe("Bearer secret");
    expect(calls[0]!.body.tools[0].function.name).toBe("propose_layout");
    expect(r.stopReason).toBe("tool_use");
    expect(r.content[0]).toMatchObject({ type: "tool_use", name: "propose_layout", input: { a: 1 } });
    expect(r.usage).toMatchObject({ input: 120, output: 30 });
  });

  it("says what the server answered when it fails", async () => {
    const fake = (async () => new Response("model not loaded", { status: 503 })) as unknown as typeof fetch;
    const p = new OwnServerProvider("m", "http://gpu:8000/v1", undefined, fake);
    await expect(p.send({ system: "s", messages: [], tools: [] } as never)).rejects.toThrow(/503: model not loaded/);
  });
});
