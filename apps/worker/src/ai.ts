import {
  aiEnabled as enabled, aiProvider as provider, aiSetting, investigateLayout, makeGateway as gatewayFrom, PROVIDERS as LIST,
  SpendCapError, type InvestigatorResult,
} from "@verixel/ai";
import { bankStatement, findKnownLabels, type DocumentModel, type KnownAlias, type LayoutProfile } from "@verixel/core";
import { q } from "./db.js";

/**
 * AI in the worker: only the new-layout investigator, and only when it is switched on
 * (AI_PROVIDER=anthropic, groq or own_server; see @verixel/ai setup).
 */
export const PROVIDERS = LIST;
export const aiProvider = provider;
export const aiEnabled = enabled;
const setting = <T>(key: string, fallback: T) => aiSetting(q, key, fallback);
export const makeGateway = () => gatewayFrom(q);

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
