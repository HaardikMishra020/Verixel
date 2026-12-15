import {
  AiGateway, AnthropicProvider, GroqProvider, investigateLayout, SpendCapError,
  type InvestigatorResult, type ModelProvider, type PriceTable,
} from "@verixel/ai";
import { bankStatement, findKnownLabels, type DocumentModel, type KnownAlias, type LayoutProfile } from "@verixel/core";
import { q } from "./db.js";

/**
 * AI in the worker: only the new-layout investigator, and only when it is switched on.
 * AI_PROVIDER picks the provider: "anthropic" (Claude; ANTHROPIC_API_KEY or `ant auth login`) or
 * "groq" (GROQ_API_KEY). Anything else means off, so a laptop or test run never spends by surprise.
 */
export const PROVIDERS = ["anthropic", "groq"] as const;
export function aiProvider(): (typeof PROVIDERS)[number] | null {
  const p = process.env.AI_PROVIDER?.trim().toLowerCase();
  return (PROVIDERS as readonly string[]).includes(p ?? "") ? (p as (typeof PROVIDERS)[number]) : null;
}
export function aiEnabled() {
  return aiProvider() !== null;
}

async function setting<T>(key: string, fallback: T): Promise<T> {
  const [r] = await q<{ value: T }>("select value from settings where key = $1 order by version desc limit 1", [key]);
  return r?.value ?? fallback;
}

async function makeProvider(): Promise<ModelProvider> {
  const which = aiProvider();
  if (which === "groq") {
    if (!process.env.GROQ_API_KEY) throw new Error("AI_PROVIDER=groq needs GROQ_API_KEY");
    return new GroqProvider(String(await setting("ai.groq_model", "openai/gpt-oss-120b")));
  }
  if (which === "anthropic") return new AnthropicProvider(String(await setting("ai.model", "claude-opus-5-5")));
  throw new Error("AI is off (set AI_PROVIDER to anthropic or groq)");
}

export async function makeGateway() {
  const cap = Number(await setting("ai.daily_spend_cap_usd", 20));
  return new AiGateway({
    provider: await makeProvider(),
    prices: await setting<PriceTable>("ai.prices", {}),
    dailyCapUsd: cap,
    spentToday: async () => {
      const [r] = await q<{ spent: string }>(
        "select coalesce(sum(cost_usd), 0) as spent from model_calls where created_at >= date_trunc('day', now())");
      return Number(r?.spent ?? 0);
    },
    log: async (c) => {
      await q(
        `insert into model_calls (document_id, purpose, provider, model, prompt_version, input_tokens, output_tokens,
                                  cost_usd, duration_ms, result, error)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [c.documentId, c.purpose, c.provider, c.model, c.promptVersion, c.inputTokens, c.outputTokens,
         c.costUsd, c.durationMs, c.result == null ? null : JSON.stringify(c.result), c.error]);
    },
  });
}

export async function investigate(documentId: string, model: DocumentModel): Promise<InvestigatorResult> {
  try {
    const stepLimit = Number(await setting("agents.investigator_step_limit", 12));
    // Labels learned from other layouts (switched-off ones left out) that occur on this page.
    const aliases = await q<KnownAlias>(
      `select kind, field, label, case when bool_or(state = 'trusted') then 'trusted' else 'candidate' end as state,
              count(distinct profile_id)::int as layouts
       from aliases where document_type = $1 and state <> 'retired' and kind is not null
       group by kind, field, label`, [bankStatement.name]);
    const knownLabels = findKnownLabels(model, aliases);
    return await investigateLayout({ gateway: await makeGateway(), model, def: bankStatement, documentId, stepLimit, knownLabels });
  } catch (e) {
    const reason = e instanceof SpendCapError ? e.message : `the investigator failed: ${(e as Error).message}`;
    return { ok: false, steps: 0, notes: [], reason };
  }
}

/** Save the investigator's layout as a candidate profile; never overwrites one. */
export async function saveCandidate(profile: LayoutProfile, documentId: string, notes: string[]) {
  const base = profile.id;
  const [{ n }] = (await q<{ n: number }>(
    "select count(*)::int as n from layout_profiles where profile->>'id' like $1", [`${base}-v%`])) as [{ n: number }];
  const saved: LayoutProfile = { ...profile, id: `${base}-v${n + 1}`, layoutVersion: n + 1, state: "candidate", source: "investigator" };
  const [row] = await q<{ id: string }>(
    `insert into layout_profiles (document_type, fingerprint, version, profile, scope, state, source)
     values ($1, '', $2, $3, $4, 'candidate', 'investigator') returning id`,
    [saved.documentType, saved.layoutVersion, JSON.stringify(saved),
     JSON.stringify({ issuer: saved.issuer, layoutVersion: saved.layoutVersion, fromDocument: documentId, notes: notes.slice(-20) })]);
  return { id: row!.id, profile: saved };
}
