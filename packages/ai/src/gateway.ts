import Anthropic from "@anthropic-ai/sdk";
import { maskSensitive } from "@verixel/core";

type MessageParam = Anthropic.Beta.BetaMessageParam;
type ContentBlock = Anthropic.Beta.BetaContentBlock;
type Tool = Anthropic.Beta.BetaTool;

/**
 * The AI gateway: every model call in Verixel goes through here. It pins the model, records the
 * prompt version, enforces the daily spending cap, retries through the SDK, and logs each call
 * (purpose, model, prompt version, tokens, cost, time, result) to `model_calls`.
 *
 * Providers are adapters: Claude through the Anthropic API, models on Groq, an own-server model
 * later. Swapping is a setting, because nothing outside this module talks to a model.
 */

export interface ModelRequest {
  system: string;
  messages: MessageParam[];
  tools: Tool[];
  maxTokens?: number;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

export interface ModelResponse {
  content: ContentBlock[];
  stopReason: string | null;
  /** The model that answered: may differ from the pinned one when a fallback ran. */
  model: string;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export interface ModelProvider {
  readonly name: string;
  readonly model: string;
  send(req: ModelRequest): Promise<ModelResponse>;
}

export interface ModelCallLog {
  documentId: string | null;
  purpose: string;
  provider: string;
  model: string;
  promptVersion: string;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  durationMs: number;
  result: unknown;
  error: string | null;
}

/** USD per million tokens: input, output, cache read, cache write. */
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-opus-5": [5, 25, 0.5, 6.25],
  "claude-opus-4-8": [5, 25, 0.5, 6.25],
  "claude-sonnet-5-5": [2, 10, 0.1, 2.5],
  "claude-sonnet-5": [2, 10, 0.2, 2.5],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
};
/** An unknown model is priced high, so the spending cap errs on the safe side. */
const UNKNOWN_PRICE: [number, number, number, number] = [10, 50, 1, 12.5];

/** Prices per million tokens; `overrides` (the `ai.prices` setting) adds or corrects models, e.g. Groq's. */
export type PriceTable = Record<string, [number, number, number?, number?]>;

export function costUsd(model: string, u: ModelResponse["usage"], overrides: PriceTable = {}): number {
  const o0 = overrides[model];
  const [i, o, cr, cw] = o0 ? [o0[0], o0[1], o0[2] ?? o0[0], o0[3] ?? o0[0]] : PRICES[model] ?? UNKNOWN_PRICE;
  return (u.input * i + u.output * o + u.cacheRead * cr + u.cacheWrite * cw) / 1_000_000;
}

export class SpendCapError extends Error {
  constructor(spent: number, cap: number) {
    super(`daily AI spending cap reached: $${spent.toFixed(2)} of $${cap.toFixed(2)}`);
  }
}

export interface GatewayOptions {
  provider: ModelProvider;
  /** Total cost logged today, in USD. */
  spentToday: () => Promise<number>;
  dailyCapUsd: number;
  log: (call: ModelCallLog) => Promise<void>;
  prices?: PriceTable;
}

export class AiGateway {
  constructor(private readonly o: GatewayOptions) {}

  get model() { return this.o.provider.model; }

  /**
   * Every call masks what it sends, whatever the caller did: digit runs and e-mails, and the
   * document's sensitive field values when the caller knows them (`sensitive`). Only text a person
   * or code wrote is masked (system prompt, user turns, tool results); the model's own turns go back
   * unchanged, as the API requires.
   */
  async call(
    meta: { purpose: string; promptVersion: string; documentId?: string | null; sensitive?: { field: string; text: string }[] },
    request: ModelRequest,
  ): Promise<ModelResponse> {
    const req = maskRequest(request, meta.sensitive ?? []);
    const spent = await this.o.spentToday();
    if (spent >= this.o.dailyCapUsd) throw new SpendCapError(spent, this.o.dailyCapUsd);
    const started = Date.now();
    const base = { documentId: meta.documentId ?? null, purpose: meta.purpose, provider: this.o.provider.name, promptVersion: meta.promptVersion };
    try {
      const res = await this.o.provider.send(req);
      await this.o.log({
        ...base, model: res.model, inputTokens: res.usage.input + res.usage.cacheRead + res.usage.cacheWrite,
        outputTokens: res.usage.output, costUsd: costUsd(res.model, res.usage, this.o.prices), durationMs: Date.now() - started,
        // What the model asked for, not the page text it was shown.
        result: { stop: res.stopReason, tools: res.content.filter((b) => b.type === "tool_use").map((b) => (b as { name: string }).name) },
        error: null,
      });
      return res;
    } catch (e) {
      await this.o.log({ ...base, model: this.o.provider.model, inputTokens: null, outputTokens: null, costUsd: null,
        durationMs: Date.now() - started, result: null, error: maskSensitive((e as Error).message, meta.sensitive).slice(0, 2000) });
      throw e;
    }
  }
}

/** Claude through the Anthropic API. Credentials come from the environment (ANTHROPIC_API_KEY or `ant auth login`). */
export class AnthropicProvider implements ModelProvider {
  readonly name = "anthropic";
  private readonly client: Anthropic;
  constructor(readonly model = "claude-opus-5-5", client?: Anthropic) {
    this.client = client ?? new Anthropic({ maxRetries: 3, timeout: 180_000 });
  }

  async send(req: ModelRequest): Promise<ModelResponse> {
    const res = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: req.maxTokens ?? 16000,
      // The system prompt and tools are fixed per prompt version, so they cache across documents.
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      cache_control: { type: "ephemeral" },
      tools: req.tools,
      messages: req.messages,
      thinking: { type: "adaptive" },
      output_config: { effort: req.effort ?? "high" },
      // On a safety decline, the API re-runs the request on a fallback model inside the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    return {
      content: res.content,
      stopReason: res.stop_reason,
      model: res.model,
      usage: {
        input: res.usage.input_tokens,
        output: res.usage.output_tokens,
        cacheRead: res.usage.cache_read_input_tokens ?? 0,
        cacheWrite: res.usage.cache_creation_input_tokens ?? 0,
      },
    };
  }
}

/** A provider that plays back scripted turns: for tests and for running the pipeline with no model. */
export class ScriptedProvider implements ModelProvider {
  readonly name = "scripted";
  readonly model = "scripted";
  readonly requests: ModelRequest[] = [];
  constructor(private readonly turn: (req: ModelRequest, n: number) => ContentBlock[]) {}
  async send(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(structuredClone(req));
    const content = this.turn(req, this.requests.length - 1);
    return {
      content,
      stopReason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
      model: this.model,
      usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 },
    };
  }
}

/** The request as it may leave the servers: see AiGateway.call. */
export function maskRequest(req: ModelRequest, known: { field: string; text: string }[]): ModelRequest {
  const m = (t: string) => maskSensitive(t, known);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const block = (b: any): any => {
    if (b.type === "text") return { ...b, text: m(b.text) };
    if (b.type === "tool_result") {
      return { ...b, content: typeof b.content === "string" ? m(b.content) : Array.isArray(b.content) ? b.content.map(block) : b.content };
    }
    return b;
  };
  return {
    ...req,
    system: m(req.system),
    messages: req.messages.map((msg) => msg.role !== "user" ? msg
      : { ...msg, content: typeof msg.content === "string" ? m(msg.content) : msg.content.map(block) }),
  };
}
