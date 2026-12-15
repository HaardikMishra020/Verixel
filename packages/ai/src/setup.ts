import { AiGateway, AnthropicProvider, type ModelProvider, type PriceTable } from "./gateway.js";
import { GroqProvider } from "./groq.js";
import { OwnServerProvider } from "./own-server.js";

/**
 * Turning AI on, shared by the worker and the API. AI_PROVIDER picks the provider: "anthropic"
 * (Claude; `ant auth login` or ANTHROPIC_API_KEY), "groq" (GROQ_API_KEY), or "own_server" (a model
 * on our own servers, such as vLLM, at OWN_MODEL_URL; see own-server.ts). Anything else means
 * off, so a laptop or test run never spends by surprise. Settings and the spend log live in the
 * database; `query` runs one statement and returns its rows.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Query = <T extends Record<string, any> = Record<string, any>>(sql: string, params?: unknown[]) => Promise<T[]>;

export const PROVIDERS = ["anthropic", "groq", "own_server"] as const;
export function aiProvider(): (typeof PROVIDERS)[number] | null {
  const p = process.env.AI_PROVIDER?.trim().toLowerCase();
  return (PROVIDERS as readonly string[]).includes(p ?? "") ? (p as (typeof PROVIDERS)[number]) : null;
}
export function aiEnabled() {
  return aiProvider() !== null;
}

export async function aiSetting<T>(query: Query, key: string, fallback: T): Promise<T> {
  const [r] = await query<{ value: T }>("select value from settings where key = $1 order by version desc limit 1", [key]);
  return r?.value ?? fallback;
}

async function makeProvider(query: Query): Promise<ModelProvider> {
  const which = aiProvider();
  if (which === "groq") {
    if (!process.env.GROQ_API_KEY) throw new Error("AI_PROVIDER=groq needs GROQ_API_KEY");
    return new GroqProvider(String(await aiSetting(query, "ai.groq_model", "openai/gpt-oss-120b")));
  }
  if (which === "own_server") {
    const url = process.env.OWN_MODEL_URL;
    if (!url) throw new Error("AI_PROVIDER=own_server needs OWN_MODEL_URL (the server's base URL up to /v1)");
    return new OwnServerProvider(String(await aiSetting(query, "ai.own_model", "Qwen/Qwen2.5-VL-7B-Instruct")), url, process.env.OWN_MODEL_KEY);
  }
  if (which === "anthropic") return new AnthropicProvider(String(await aiSetting(query, "ai.model", "claude-opus-5-5")));
  throw new Error("AI is off (set AI_PROVIDER to anthropic, groq or own_server)");
}

/** A gateway with the daily spend cap, prices and call log from the database. */
export async function makeGateway(query: Query) {
  return new AiGateway({
    provider: await makeProvider(query),
    prices: await aiSetting<PriceTable>(query, "ai.prices", {}),
    dailyCapUsd: Number(await aiSetting(query, "ai.daily_spend_cap_usd", 20)),
    spentToday: async () => {
      const [r] = await query<{ spent: string }>(
        "select coalesce(sum(cost_usd), 0) as spent from model_calls where created_at >= date_trunc('day', now())");
      return Number(r?.spent ?? 0);
    },
    log: async (c) => {
      await query(
        `insert into model_calls (document_id, purpose, provider, model, prompt_version, input_tokens, output_tokens,
                                  cost_usd, duration_ms, result, error)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [c.documentId, c.purpose, c.provider, c.model, c.promptVersion, c.inputTokens, c.outputTokens,
         c.costUsd, c.durationMs, c.result == null ? null : JSON.stringify(c.result), c.error]);
    },
  });
}
