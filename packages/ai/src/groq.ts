import type Anthropic from "@anthropic-ai/sdk";
import Groq from "groq-sdk";
import type { ModelProvider, ModelRequest, ModelResponse } from "./gateway.js";

type GroqMessage = Groq.Chat.ChatCompletionMessageParam;
type GroqTool = Groq.Chat.ChatCompletionTool;
type ContentBlock = Anthropic.Beta.BetaContentBlock;

/**
 * Models on Groq, behind the same gateway. The rest of Verixel speaks one message format (content
 * blocks with tool_use and tool_result); this adapter translates it to Groq's chat-completions
 * format and back, so the investigator runs unchanged on either provider.
 *
 * Credentials: GROQ_API_KEY. The model is the `ai.groq_model` setting.
 */
export class GroqProvider implements ModelProvider {
  readonly name = "groq";
  private readonly client: Pick<Groq, "chat">;
  constructor(readonly model: string, client?: Pick<Groq, "chat">) {
    this.client = client ?? new Groq({ maxRetries: 3, timeout: 180_000 });
  }

  async send(req: ModelRequest): Promise<ModelResponse> {
    const res = await this.client.chat.completions.create({
      model: this.model,
      messages: toGroqMessages(req),
      tools: req.tools.map(toGroqTool),
      tool_choice: "auto",
      max_completion_tokens: req.maxTokens ?? 8192,
    });
    const choice = res.choices[0];
    const content = choice ? fromGroqMessage(choice.message) : [];
    return {
      content,
      stopReason: STOP[choice?.finish_reason ?? "stop"] ?? "end_turn",
      model: res.model,
      usage: {
        input: res.usage?.prompt_tokens ?? 0,
        output: res.usage?.completion_tokens ?? 0,
        cacheRead: 0,
        cacheWrite: 0,
      },
    };
  }
}

const STOP: Record<string, string> = { stop: "end_turn", tool_calls: "tool_use", function_call: "tool_use", length: "max_tokens" };

export function toGroqTool(t: Anthropic.Beta.BetaTool): GroqTool {
  return { type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema as Record<string, unknown> } };
}

const textOf = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (b?.type === "text" ? b.text : "")).join("\n") : "";

export function toGroqMessages(req: ModelRequest): GroqMessage[] {
  const out: GroqMessage[] = [{ role: "system", content: req.system }];
  for (const m of req.messages) {
    if (typeof m.content === "string") {
      out.push(m.role === "user" ? { role: "user", content: m.content } : { role: "assistant", content: m.content });
      continue;
    }
    if (m.role === "assistant") {
      // Thinking blocks belong to Claude and are dropped; text and tool calls carry over.
      const text = m.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
      const calls = m.content.filter((b) => b.type === "tool_use") as Anthropic.Beta.BetaToolUseBlockParam[];
      out.push({
        role: "assistant",
        content: text || null,
        ...(calls.length ? {
          tool_calls: calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } })),
        } : {}),
      });
      continue;
    }
    // A user turn: tool results become tool messages, in order; any text stays a user message.
    const text: string[] = [];
    for (const b of m.content ?? []) {
      if (b.type === "tool_result") {
        const r = b as Anthropic.Beta.BetaToolResultBlockParam;
        const body = textOf(r.content);
        out.push({ role: "tool", tool_call_id: r.tool_use_id, content: r.is_error ? `ERROR: ${body}` : body });
      } else if (b.type === "text") {
        text.push((b as { text: string }).text);
      }
    }
    if (text.length) out.push({ role: "user", content: text.join("\n") });
  }
  return out;
}

export function fromGroqMessage(msg: Groq.Chat.ChatCompletionMessage): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  if (msg.content) blocks.push({ type: "text", text: msg.content, citations: null } as ContentBlock);
  for (const call of msg.tool_calls ?? []) {
    let input: unknown;
    try {
      input = JSON.parse(call.function.arguments || "{}");
    } catch {
      // Kept as is: the tool rejects it with a schema error the model can see and fix.
      input = { invalid_json: call.function.arguments };
    }
    blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input } as ContentBlock);
  }
  return blocks;
}
