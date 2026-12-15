import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  allRefs, bankStatement, exampleRegion, extractDocument, getValue, layoutProfileSchema, maskForLog, type LayoutProfile,
} from "@verixel/core";
import { Db } from "../db/db";
import type { User } from "../auth/auth.service";
import { defOf, DocumentsService } from "../documents/documents.service";
import { RulesService } from "./rules.service";

/** The provider the worker uses (the same environment variable), or null when AI is off. */
const aiProviderName = () => {
  const p = process.env.AI_PROVIDER?.trim().toLowerCase();
  return p === "anthropic" || p === "groq" || p === "own_server" ? p : null;
};
type State = LayoutProfile["state"];

interface ProfileRow {
  id: string; profile: unknown; state: State; source: string; scope: Record<string, unknown> | null;
  uses: number; corrections: number; approved_docs: number; state_reason: string | null;
  state_changed_by: string | null; created_at: string; state_changed_at: string;
}

/**
 * The learning lifecycle for layout profiles: candidate → trusted → retired.
 *
 * - A candidate becomes trusted only when enough documents read with it were approved since it
 *   became a candidate (setting
 *   learning.trusted_after_approved_docs), by enough different people
 *   (learning.min_distinct_approvers), and a replay over every one of those approved documents
 *   reads exactly the approved values. One reviewer is not enough to trust a layout.
 * - Corrections count against a profile. Past learning.retire_after_corrections, a trusted profile
 *   is demoted to candidate (the bank probably changed its layout) and a candidate is retired.
 * - A person can switch any profile off (retire) or back on (candidate) from the Learning page.
 *   Nobody can mark a profile trusted by hand: only the replay does.
 */
@Injectable()
export class LearningService {
  private readonly log = new Logger("learning");
  constructor(private readonly db: Db, private readonly docs: DocumentsService, private readonly rules: RulesService) {}

  private async setting(key: string, fallback: number) {
    const [r] = await this.db.query<{ value: unknown }>("select value from settings where key = $1 order by version desc limit 1", [key]);
    return r ? Number(r.value) : fallback;
  }

  private async setState(id: string, state: State, reason: string, by: string) {
    await this.db.query(
      `update layout_profiles set state = $2, state_reason = $3, state_changed_by = $4, state_changed_at = now(),
              corrections = case when state <> $2 then 0 else corrections end
       where id = $1`, [id, state, reason, by]);
    this.log.log(`profile ${id} → ${state}: ${reason}`);
  }

  private async profileOf(documentId: string) {
    const [r] = await this.db.query<{ id: string; state: State }>(
      `select p.id, p.state from documents d join layout_profiles p on p.id = d.matched_profile_id where d.id = $1`, [documentId]);
    return r;
  }

  /** After an approval: count it, then see whether the profile has earned trust. */
  async onApproved(documentId: string, approver: string) {
    await this.confirmExamples(documentId, approver);
    await this.rules.onApproved(documentId, approver);
    const p = await this.profileOf(documentId);
    if (!p) return;
    await this.db.query("update layout_profiles set approved_docs = approved_docs + 1, uses = uses + 1 where id = $1", [p.id]);
    return p.state === "candidate" ? this.evaluate(p.id, "system") : { promoted: false, reason: `the profile is ${p.state}` };
  }

  /** After a reviewer corrected a value on a document read with a profile. */
  async onCorrected(documentId: string, valueRef?: string) {
    // Saving the value it already had confirms the reading: nothing to learn, nothing against anyone.
    if (valueRef && !(await this.changed(documentId, valueRef))) return;
    if (valueRef) await this.recordExample(documentId, valueRef);
    await this.rules.onCorrected(documentId, valueRef);
    const p = await this.profileOf(documentId);
    if (!p || p.state === "retired") return;
    const limit = await this.setting("learning.retire_after_corrections", 3);
    const [{ corrections }] = await this.db.query<{ corrections: number }>(
      "update layout_profiles set corrections = corrections + 1 where id = $1 returning corrections", [p.id]);
    if (corrections < limit) return;
    if (p.state === "trusted") await this.setState(p.id, "candidate", `demoted: ${corrections} corrections since it was trusted; the layout may have changed`, "system");
    else await this.setState(p.id, "retired", `retired: ${corrections} corrections while it was a candidate`, "system");
  }

  /** Whether the latest version of a value differs from the one before it. */
  private async changed(documentId: string, valueRef: string) {
    const v = await this.db.query<{ value: unknown; raw_text: string | null }>(
      `select value, raw_text from extracted_values
       where document_id = $1 and value_ref = $2 and read_no = (select read_no from documents where id = $1)
       order by value_version desc limit 2`, [documentId, valueRef]);
    return v.length < 2 || JSON.stringify(v[0]!.value) !== JSON.stringify(v[1]!.value);
  }

  /**
   * Replay: read every approved document of this profile again with it, and compare each value
   * with the approved one. Returns the differences (empty when the profile reads them all exactly).
   */
  async replay(id: string) {
    const [row] = await this.db.query<{ profile: unknown; state: State }>("select profile, state from layout_profiles where id = $1", [id]);
    if (!row) throw new NotFoundException("no such profile");
    const profile = { ...layoutProfileSchema.parse(row.profile), state: row.state };
    const docs = await this.db.query<{ id: string }>(
      `select d.id from documents d join files f on f.id = d.file_id
       where d.matched_profile_id = $1 and d.status = 'approved' and d.audit_of is null and f.purged_at is null
       order by d.created_at`, [id]); // a deleted original has no page text to read again
    const differences: { document: string; value_ref: string; approved: unknown; read: unknown }[] = [];
    // Rules in force are part of how the layout reads: approved values may rest on them.
    const rules = await this.rules.activeRules();
    for (const { id: docId } of docs) {
      const doc = await this.docs.loadDoc(docId);
      const def = defOf(doc);
      const model = await this.docs.loadModel(doc);
      const run = extractDocument(model, [], def, undefined, profile, rules);
      const approved = new Map((await this.docs.loadValues(docId)).map((v) => [v.value_ref, v.value]));
      if (run.outcome !== "read") {
        differences.push({ document: docId, value_ref: "*", approved: "approved values", read: run.reason });
        continue;
      }
      const refs = new Set([...approved.keys(), ...allRefs(run.doc)]);
      for (const ref of refs) {
        const read = getValue(run.doc, ref)?.value ?? null;
        const ok = JSON.stringify(read) === JSON.stringify(approved.get(ref) ?? null);
        if (!ok) differences.push({ document: docId, value_ref: ref, approved: approved.get(ref) ?? null, read });
      }
    }
    return { documents: docs.length, differences };
  }

  /** Promote a candidate when the approvals and the replay bear it out; otherwise say why not. */
  async evaluate(id: string, by: string) {
    const [p] = await this.db.query<ProfileRow>("select * from layout_profiles where id = $1", [id]);
    if (!p) throw new NotFoundException("no such profile");
    if (p.state !== "candidate") return { promoted: false, reason: `the profile is ${p.state}` };
    const needDocs = await this.setting("learning.trusted_after_approved_docs", 3);
    const needPeople = await this.setting("learning.min_distinct_approvers", 2);
    const [{ docs, people }] = await this.db.query<{ docs: number; people: number }>(
      `select count(distinct d.id)::int as docs, count(distinct a.approved_by)::int as people
       from documents d join approvals a on a.document_id = d.id
       join layout_profiles p on p.id = d.matched_profile_id
       -- Only approvals since the profile's last state change count: a demoted layout earns trust anew.
       where d.matched_profile_id = $1 and d.status = 'approved' and d.audit_of is null and a.created_at > p.state_changed_at`, [id]);
    let reason: string | null = null;
    if (docs < needDocs) reason = `${docs} of ${needDocs} approved documents since it became a candidate`;
    else if (people < needPeople) reason = `approved by ${people} person, needs ${needPeople} different people`;
    if (!reason) {
      const r = await this.replay(id);
      if (r.differences.length) {
        const first = r.differences[0]!;
        reason = `replay: ${r.differences.length} value(s) differ from what was approved, e.g. ${first.value_ref}`;
      } else {
        await this.setState(id, "trusted", `trusted: ${docs} approved documents by ${people} people, replay read all of them exactly`, by);
        return { promoted: true, reason: null };
      }
    }
    await this.db.query("update layout_profiles set state_reason = $2 where id = $1", [id, `candidate: ${reason}`]);
    return { promoted: false, reason };
  }

  async list() {
    const windowDocs = await this.setting("profile_health.window_docs", 10);
    const rows = await this.db.query<ProfileRow & { origin_name: string | null; documents: number; ai_cost: string | null; recent: number; recent_failing: number }>(
      `select p.id, p.profile, p.state, p.source, p.scope, p.uses, p.corrections, p.approved_docs, p.state_reason,
              p.state_changed_by, p.created_at, p.state_changed_at,
              f.original_name as origin_name,
              (select count(*)::int from documents d where d.matched_profile_id = p.id and d.audit_of is null) as documents,
              (select sum(cost_usd) from model_calls m where m.document_id = (p.scope->>'fromDocument')::uuid) as ai_cost,
              h.recent, h.recent_failing
       from layout_profiles p
       left join lateral (
         -- Health: the latest read of each of the recent documents since the last state change (5.5).
         select count(*)::int as recent, count(*) filter (where check_failed > 0)::int as recent_failing
         from (select * from (select distinct on (pr.document_id) pr.document_id, pr.check_failed, pr.created_at
                              from profile_reads pr where pr.profile_id = p.id and pr.created_at >= p.state_changed_at
                              order by pr.document_id, pr.created_at desc) l
               order by created_at desc limit $1) w
       ) h on true
       left join documents od on od.id = (p.scope->>'fromDocument')::uuid
       left join files f on f.id = od.file_id
       order by p.created_at desc`, [windowDocs]);
    return rows.map((r) => {
      const prof = r.profile as LayoutProfile;
      return {
        id: r.id, name: prof.id, issuer: prof.issuer, state: r.state, source: r.source,
        origin: r.scope?.fromDocument ? { document: r.scope.fromDocument, name: r.origin_name } : null,
        documents: r.documents, approved_docs: r.approved_docs, corrections: r.corrections,
        health: { recent: r.recent ?? 0, failing: r.recent_failing ?? 0 },
        state_reason: r.state_reason, state_changed_by: r.state_changed_by, state_changed_at: r.state_changed_at,
        created_at: r.created_at, ai_cost_usd: r.ai_cost == null ? null : Number(r.ai_cost),
        columns: Object.fromEntries(Object.entries(prof.table.columns).map(([k, c]) => [k, c.labels[0]])),
      };
    });
  }

  // ── Aliases ─────────────────────────────────────────────────────────────
  // Made by a trigger from every saved layout's labels (migration 008); they follow their layout's
  // state unless a person switched them off here.

  async aliases() {
    return this.db.query(
      `select a.id, a.document_type, a.kind, a.field, a.label, a.state, a.switched_off, a.state_reason, a.state_changed_by,
              a.state_changed_at, a.profile_id, p.profile->>'id' as profile_name, p.profile->>'issuer' as issuer, p.source,
              (select count(*)::int from documents d where d.matched_profile_id = a.profile_id) as documents
       from aliases a join layout_profiles p on p.id = a.profile_id
       order by a.document_type, a.kind, a.field, lower(a.label), p.created_at`);
  }

  async setAlias(id: string, on: boolean, user: User) {
    const [r] = await this.db.query<{ state: State }>(
      `update aliases a set switched_off = $2, state_changed_by = $3, state_changed_at = now(),
              state = case when $2 then 'retired' else p.state end,
              state_reason = case when $2 then 'switched off by ' || $3 else 'switched back on by ' || $3 || '; follows its layout' end
       from layout_profiles p where p.id = a.profile_id and a.id = $1
       returning a.state`, [id, !on, user.email]);
    if (!r) throw new NotFoundException("no such alias");
    return { state: r.state };
  }

  // ── Corrected examples ──────────────────────────────────────────────────
  // Every correction keeps the lines around the value, the wrong reading and the right one, scoped
  // to the layout that read it. Trusted once someone other than the corrector approves the document;
  // a later correction of the same value supersedes it. The model reads them in Phase 4.

  private async recordExample(documentId: string, valueRef: string) {
    try {
      const doc = await this.docs.loadDoc(documentId);
      const def = defOf(doc);
      const [c] = await this.db.query<{ id: string; from_value: { raw: string | null; value: unknown };
        to_value: { raw: string | null; value: unknown }; corrected_by: string; reason: string | null; not_on_page: boolean }>(
        `select id, from_value, to_value, corrected_by, reason, not_on_page from corrections
         where document_id = $1 and value_ref = $2 order by created_at desc limit 1`, [documentId, valueRef]);
      if (!c) return;
      // The region holds the value as it was read and as it was corrected.
      const versions = await this.db.query<{ grounding: string[] }>(
        `select grounding from extracted_values where document_id = $1 and value_ref = $2
           and read_no = (select read_no from documents where id = $1)
         order by value_version desc limit 2`, [documentId, valueRef]);
      const region = exampleRegion(await this.docs.loadModel(doc), versions.flatMap((v) => v.grounding));
      const field = valueRef.split(":").at(-1)!;
      await this.db.query(
        `update examples set state = 'retired', state_reason = 'superseded by a later correction', state_changed_at = now(),
                state_changed_by = 'system'
         where document_id = $1 and value_ref = $2 and state <> 'retired'`, [documentId, valueRef]);
      await this.db.query(
        `insert into examples (document_id, profile_id, correction_id, value_ref, field, region, reading, scope, state,
                               state_reason, created_by, state_changed_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'candidate', 'from a correction; trusted when someone else approves the document', $9, 'system')`,
        [documentId, doc.matched_profile_id ?? null, c.id, valueRef, field, region && JSON.stringify(region),
         JSON.stringify({ wrong: c.from_value, right: c.to_value, reason: c.reason, not_on_page: c.not_on_page }),
         JSON.stringify({ profile: doc.matched_profile_id ?? null }), c.corrected_by]);
    } catch (e) {
      // An example is a by-product of the correction; failing to keep one must not fail the correction.
      this.log.warn(maskForLog(`no example kept for ${documentId} ${valueRef}: ${(e as Error).message}`));
    }
  }

  private async confirmExamples(documentId: string, approver: string) {
    await this.db.query(
      `update examples set state = 'trusted', state_changed_at = now(), state_changed_by = $2,
              state_reason = 'confirmed: ' || $2 || ' approved the document'
       where document_id = $1 and state = 'candidate' and created_by <> $2`, [documentId, approver]);
    await this.db.query(
      `update examples set state_reason = 'approved by the person who made the correction; needs a second person'
       where document_id = $1 and state = 'candidate' and created_by = $2`, [documentId, approver]);
  }

  async examples() {
    return this.db.query(
      `select e.id, e.value_ref, e.field, e.region, e.reading, e.state, e.state_reason, e.created_by, e.created_at,
              e.document_id, f.original_name as document_name, p.profile->>'id' as profile_name
       from examples e
       left join documents d on d.id = e.document_id left join files f on f.id = d.file_id
       left join layout_profiles p on p.id = e.profile_id
       order by e.created_at desc limit 200`);
  }

  async setExample(id: string, on: boolean, user: User) {
    const [r] = await this.db.query<{ state: State }>(
      `update examples set state = case when $2 then 'candidate' else 'retired' end, state_changed_by = $3, state_changed_at = now(),
              state_reason = case when $2 then 'switched back on by ' || $3 else 'switched off by ' || $3 end
       where id = $1 returning state`, [id, on, user.email]);
    if (!r) throw new NotFoundException("no such example");
    return { state: r.state };
  }

  async aiSpend() {
    const [r] = await this.db.query<{ today: string; calls: number; month: string }>(
      `select coalesce(sum(cost_usd) filter (where created_at >= date_trunc('day', now())), 0) as today,
              count(*) filter (where created_at >= date_trunc('day', now()))::int as calls,
              coalesce(sum(cost_usd) filter (where created_at >= date_trunc('month', now())), 0) as month
       from model_calls`);
    return { today_usd: Number(r!.today), calls_today: r!.calls, month_usd: Number(r!.month),
             cap_usd: await this.setting("ai.daily_spend_cap_usd", 20), provider: aiProviderName() };
  }

  async retire(id: string, user: User) {
    await this.setState(id, "retired", `switched off by ${user.email}`, user.email);
    return { state: "retired" };
  }

  async restore(id: string, user: User) {
    await this.setState(id, "candidate", `switched back on by ${user.email}; trusted again only after replay`, user.email);
    return this.evaluate(id, user.email);
  }
}
