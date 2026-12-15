import type Groq from "groq-sdk";
import type { ModelProvider, ModelRequest, ModelResponse } from "./gateway.js";
import { fromGroqMessage, toGroqMessages, toGroqTool } from "./groq.js";

/**
 * A model on our own servers (6.3): any server that speaks the OpenAI chat-completions format,
 * such as vLLM (`vllm serve <model> --enable-auto-tool-choice --tool-call-parser <parser>`) serving
 * an open vision-language model. Nothing leaves our network and there is no per-call price. The
 * message translation is the Groq adapter's: both speak the same format.
 *
 * OWN_MODEL_URL is the server's base URL up to /v1 (http://gpu-box:8000/v1); OWN_MODEL_KEY is sent
 * as a bearer token if the server wants one. The model is the `ai.own_model` setting.
 */
export class OwnServerProvider implements ModelProvider {
  readonly name = "own_server";
  constructor(
    readonly model: string,
    private readonly baseUrl: string,
    private readonly key?: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async send(req: ModelRequest): Promise<ModelResponse> {
    const body = {
      model: this.model,
      messages: toGroqMessages(req),
      tools: req.tools.map(toGroqTool),
      tool_choice: "auto",
      max_tokens: req.maxTokens ?? 8192,
    };
    const r = await this.fetchFn(`${this.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(this.key ? { authorization: `Bearer ${this.key}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(300_000),
    });
    if (!r.ok) throw new Error(`own model server ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const res = (await r.json()) as Groq.Chat.ChatCompletion;
    const choice = res.choices?.[0];
    return {
      content: choice ? fromGroqMessage(choice.message) : [],
      stopReason: STOP[choice?.finish_reason ?? "stop"] ?? "end_turn",
      model: res.model ?? this.model,
      usage: { input: res.usage?.prompt_tokens ?? 0, output: res.usage?.completion_tokens ?? 0, cacheRead: 0, cacheWrite: 0 },
    };
  }
}

const STOP: Record<string, string> = { stop: "end_turn", tool_calls: "tool_use", function_call: "tool_use", length: "max_tokens" };
