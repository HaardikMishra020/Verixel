import { ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";
import { aiEnabled, aiSetting, interpretInstruction, makeGateway, SpendCapError, type Query } from "@verixel/ai";
import {
  allRefs, bankStatement, checkRuleFields, extractDocument, getValue, layoutProfileSchema, ruleProposalSchema,
  maskForLog, ruleSchema, sensitiveValues, type ExtractionRun, type LayoutProfile, type Rule, type RuleProposal, type RuleScope,
} from "@verixel/core";
import type { User } from "../auth/auth.service";
import { Db } from "../db/db";
import { defOf, DocumentsService } from "../documents/documents.service";
import { PipelineQueue } from "../queue/pipeline-queue";

type State = Rule["state"];

interface RuleRow {
  id: string; document_type: string; condition: unknown; action: unknown; scope: RuleScope; state: State;
  source_instruction: string | null; uses: number; corrections: number; created_by: string;
  approved_by: string[] | null; created_at: string; from_document: string | null; state_reason: string | null;
  state_changed_by: string | null; state_changed_at: string; last_replay: unknown;
}

export interface ReplayResult {
  documents: number;
  /** Approved values that were right and the rule would change. Any harm stops the rule. */
  harmed: number;
  /** Approved values the rule would put right (they had been corrected by hand). */
  fixed: number;
  examples: { document: string; name: string; value_ref: string; approved: unknown; with_rule: unknown; harm: boolean }[];
}

const toRule = (r: RuleRow): Rule => ruleSchema.parse({
  id: r.id, documentType: r.document_type, condition: r.condition, action: r.action, scope: r.scope,
  state: r.state, sourceInstruction: r.source_instruction,
});

/**
 * Rules: structured changes to how rows are read, with the same lifecycle as layout profiles.
 *
 * - A rule is saved only from a preview: what it changes on this document and a replay over every
 *   approved document in its scope. A rule that would change an approved value that was right is
 *   refused.
 * - It starts as a candidate at the narrowest scope (one bank, one layout). Values it touches stay
 *   Needs a look.
 * - It becomes trusted after it changed enough approved documents (learning.rule_trusted_after_approved_docs),
 *   with no correction against it, a clean replay, and a second person: someone other than its
 *   author approved one of those documents or approved the rule (5.4).
 * - Widening it to every layout of the bank needs a second person and a clean replay on the wider
 *   scope, and makes it a candidate again.
 * - Corrections to values it touched count against it; past learning.rule_retire_after_corrections a
 *   candidate is retired and a trusted rule goes back to candidate.
 */
@Injectable()
export class RulesService {
  private readonly log = new Logger("rules");
  constructor(private readonly db: Db, private readonly docs: DocumentsService, private readonly queue: PipelineQueue) {}

  private async setting(key: string, fallback: number) {
    const [r] = await this.db.query<{ value: unknown }>("select value from settings where key = $1 order by version desc limit 1", [key]);
    return r ? Number(r.value) : fallback;
  }

  private async setState(id: string, state: State, reason: string, by: string) {
    await this.db.query(
      `update rules set state = $2, state_reason = $3, state_changed_by = $4, state_changed_at = now(),
              corrections = case when state <> $2 then 0 else corrections end where id = $1`, [id, state, reason, by]);
    this.log.log(`rule ${id} → ${state}: ${reason}`);
  }

  async activeRules(): Promise<Rule[]> {
    const rows = await this.db.query<RuleRow>("select * from rules where state <> 'retired' order by created_at");
    return rows.map(toRule);
  }

  private async rule(id: string) {
    const [r] = await this.db.query<RuleRow>("select * from rules where id = $1", [id]);
    if (!r) throw new NotFoundException("no such rule");
    return r;
  }

  /** The layout a document was read with: rules are scoped to it. */
  private async layoutOf(documentId: string): Promise<LayoutProfile> {
    const [r] = await this.db.query<{ profile: unknown; state: LayoutProfile["state"] }>(
      `select p.profile, p.state from documents d join layout_profiles p on p.id = d.matched_profile_id where d.id = $1`, [documentId]);
    if (!r) throw new UnprocessableEntityException("this document was not read with a saved layout, so a rule has no layout to belong to");
    return { ...layoutProfileSchema.parse(r.profile), state: r.state };
  }

  private async read(documentId: string, profile: LayoutProfile, rules: Rule[]): Promise<Extract<ExtractionRun, { outcome: "read" }>> {
    const doc = await this.docs.loadDoc(documentId);
    const def = defOf(doc);
    const model = await this.docs.loadModel(doc);
    const run = extractDocument(model, [], def, undefined, profile, rules);
    if (run.outcome !== "read") throw new UnprocessableEntityException(`the document could not be read again: ${run.reason}`);
    return run;
  }

  private async defFor(documentId: string) {
    return defOf(await this.docs.loadDoc(documentId));
  }

  private validate(p: Pick<Rule, "condition" | "action">, def: ReturnType<typeof defOf>) {
    if (!def.table) throw new UnprocessableEntityException(`a ${def.name} has no table rows for a rule to act on`);
    const problems = checkRuleFields(p, Object.keys(def.table.columns));
    if (problems.length) throw new UnprocessableEntityException(problems.join("; "));
  }

  /**
   * Replay: read every approved document in the rule's scope with and without it, and compare each
   * value with the approved one.
   */
  async replay(rule: Rule): Promise<ReplayResult> {
    const docs = await this.db.query<{ id: string; profile: unknown; pstate: LayoutProfile["state"]; name: string }>(
      `select d.id, p.profile, p.state as pstate, f.original_name as name
       from documents d join layout_profiles p on p.id = d.matched_profile_id join files f on f.id = d.file_id
       where d.status = 'approved' and d.audit_of is null and f.purged_at is null and p.document_type = $1 and p.profile->>'issuer' = $2
         and ($3::int is null or (p.profile->>'layoutVersion')::int = $3)
       order by d.created_at`, [rule.documentType, rule.scope.issuer, rule.scope.layoutVersion]);
    const others = (await this.activeRules()).filter((r) => r.id !== rule.id);
    const out: ReplayResult = { documents: docs.length, harmed: 0, fixed: 0, examples: [] };
    for (const d of docs) {
      const profile = { ...layoutProfileSchema.parse(d.profile), state: d.pstate };
      const without = await this.read(d.id, profile, others);
      const withRule = await this.read(d.id, profile, [...others, rule]);
      const approved = new Map((await this.docs.loadValues(d.id)).map((v) => [v.value_ref, v.value]));
      const refs = new Set([...approved.keys(), ...allRefs(without.doc), ...allRefs(withRule.doc)]);
      const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
      for (const ref of refs) {
        const was = getValue(without.doc, ref)?.value ?? null;
        const now = getValue(withRule.doc, ref)?.value ?? null;
        if (same(was, now)) continue;
        const ok = approved.get(ref) ?? null;
        const harm = same(was, ok) && !same(now, ok);
        if (harm) out.harmed++;
        else if (same(now, ok)) out.fixed++;
        if (out.examples.length < 20) out.examples.push({ document: d.id, name: d.name, value_ref: ref, approved: ok, with_rule: now, harm });
      }
    }
    return out;
  }

  /** What a proposed rule would do: on this document, and replayed over approved documents. */
  async preview(documentId: string, input: RuleProposal) {
    const p = ruleProposalSchema.parse(input);
    const def = await this.defFor(documentId);
    this.validate(p, def);
    const profile = await this.layoutOf(documentId);
    const rule: Rule = ruleSchema.parse({
      id: "proposed", documentType: def.name, condition: p.condition, action: p.action, state: "candidate",
      scope: { issuer: profile.issuer, layoutVersion: p.allLayouts ? null : profile.layoutVersion },
      sourceInstruction: p.instruction ?? null,
    });
    const others = await this.activeRules();
    const before = await this.read(documentId, profile, others);
    const after = await this.read(documentId, profile, [...others, rule]);
    const failed = (run: typeof before) => run.results.filter((r) => r.outcome === "failed").map((r) => r.message ?? r.checkId);
    return {
      rule: { condition: rule.condition, action: rule.action, scope: rule.scope },
      changes: after.ruleChanges.filter((c) => c.ruleId === "proposed").map(({ row, action, description }) => ({ row, action, description })),
      before: { summary: before.summary, failed: failed(before) },
      after: { summary: after.summary, failed: failed(after) },
      replay: await this.replay(rule),
    };
  }

  /** Save a proposal as a candidate rule (after its preview), then read the document again with it. */
  /**
   * Words → a draft rule, by the instruction interpreter (5.2). Only when AI is on. The draft is
   * returned for the reviewer to preview and save; nothing is saved here.
   */
  async interpret(documentId: string, instruction: string) {
    const words = instruction?.trim();
    if (!words) throw new UnprocessableEntityException("say in words what is wrong first");
    if (words.length > 500) throw new UnprocessableEntityException("keep the instruction under 500 characters");
    if (!aiEnabled()) throw new ServiceUnavailableException("AI is off (set AI_PROVIDER to anthropic, groq or own_server); build the rule by hand below");
    const profile = await this.layoutOf(documentId);
    const run = await this.read(documentId, profile, await this.activeRules());
    const def = await this.defFor(documentId);
    const columns = Object.keys(def.table?.columns ?? {});
    const rows = run.doc.rows.map((r, n) => ({ n, cells: Object.fromEntries(columns.map((c) => [c, r[c]?.raw ?? null])) }));
    const query: Query = (sql, params) => this.db.query(sql, params) as never;
    try {
      const r = await interpretInstruction({
        gateway: await makeGateway(query), instruction: words, columns, rows, issuer: profile.issuer, documentId,
        sensitive: sensitiveValues(run.doc, def),
        stepLimit: Number(await aiSetting(query, "agents.interpreter_step_limit", 6)),
        preview: async (p) => {
          const pv = await this.preview(documentId, p);
          return { changes: pv.changes, failedBefore: pv.before.failed, failedAfter: pv.after.failed,
                   replay: { documents: pv.replay.documents, harmed: pv.replay.harmed, fixed: pv.replay.fixed } };
        },
      });
      this.log.log(maskForLog(`interpreter on ${documentId}: ${r.ok ? "proposed a rule" : r.reason} (${r.steps} steps)`, sensitiveValues(run.doc, def)));
      return { ok: r.ok, proposal: r.proposal ?? null, explanation: r.explanation ?? null, reason: r.reason ?? null, notes: r.notes };
    } catch (e) {
      if (e instanceof SpendCapError) throw new ServiceUnavailableException(e.message);
      throw e;
    }
  }

  async create(documentId: string, input: RuleProposal, user: User) {
    const preview = await this.preview(documentId, input);
    const def = await this.defFor(documentId);
    if (!preview.changes.length) throw new UnprocessableEntityException("the rule changes nothing on this document");
    // A rule must not make the document it was written on worse: more values whose checks fail.
    if (preview.after.summary.check_failed > preview.before.summary.check_failed) {
      throw new UnprocessableEntityException(
        `the rule makes this document's checks worse (${preview.before.summary.check_failed} → ${preview.after.summary.check_failed} values failing); narrow it`);
    }
    if (preview.replay.harmed) {
      throw new UnprocessableEntityException(`the rule would change ${preview.replay.harmed} approved value(s) that were right; narrow it`);
    }
    const p = ruleProposalSchema.parse(input);
    const [row] = await this.db.query<{ id: string }>(
      `insert into rules (document_type, condition, action, source_instruction, scope, created_by, from_document, state_reason, state_changed_by, last_replay)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$6,$9) returning id`,
      [def.name, JSON.stringify(p.condition), JSON.stringify(p.action), p.instruction ?? null, JSON.stringify(preview.rule.scope),
       user.email, documentId, `candidate: made from a review by ${user.email}`,
       JSON.stringify({ ...preview.replay, examples: undefined, at: new Date().toISOString() })]);
    const [doc] = await this.db.query<{ status: string }>("select status from documents where id = $1", [documentId]);
    if (doc && doc.status !== "approved") {
      await this.db.query("update documents set status = 'received', updated_at = now() where id = $1", [documentId]);
      await this.queue.enqueue(documentId);
    }
    return { id: row!.id, preview };
  }

  async list() {
    const rows = await this.db.query<RuleRow & { origin_name: string | null; documents: number; approved_docs: number }>(
      `select r.*, f.original_name as origin_name,
              (select count(distinct a.document_id)::int from rule_applications a where a.rule_id = r.id) as documents,
              (select count(distinct a.document_id)::int from rule_applications a join documents d on d.id = a.document_id
                where a.rule_id = r.id and d.status = 'approved' and d.audit_of is null) as approved_docs
       from rules r left join documents d on d.id = r.from_document left join files f on f.id = d.file_id
       order by r.created_at desc`);
    return rows.map((r) => ({
      id: r.id, state: r.state, condition: r.condition, action: r.action, scope: r.scope,
      instruction: r.source_instruction, created_by: r.created_by, approved_by: r.approved_by ?? [],
      origin: r.from_document ? { document: r.from_document, name: r.origin_name } : null,
      documents: r.documents, approved_docs: r.approved_docs, corrections: r.corrections,
      state_reason: r.state_reason, state_changed_at: r.state_changed_at, created_at: r.created_at, last_replay: r.last_replay,
    }));
  }

  async replayById(id: string) {
    return this.replay(toRule(await this.rule(id)));
  }

  /** A second person agrees with a rule. The author cannot approve their own rule. */
  async approve(id: string, user: User) {
    const r = await this.rule(id);
    if (r.created_by === user.email) throw new ForbiddenException("a rule needs a second person: its author cannot approve it");
    await this.db.query("update rules set approved_by = array(select distinct unnest(coalesce(approved_by, '{}') || $2::text)) where id = $1", [id, user.email]);
    return this.evaluate(id, user.email);
  }

  /** Every layout of the bank instead of one: a second person, and a clean replay on the wider scope. */
  async widen(id: string, user: User) {
    const r = await this.rule(id);
    if (r.state === "retired") throw new UnprocessableEntityException("the rule is switched off");
    if (r.scope.layoutVersion === null) return { widened: false, reason: "the rule already covers every layout of this bank" };
    if (r.created_by === user.email) throw new ForbiddenException("widening a rule needs a second person: its author cannot widen it");
    const wider = { ...toRule(r), scope: { ...r.scope, layoutVersion: null } };
    const replay = await this.replay(wider);
    if (replay.harmed) return { widened: false, reason: `replay on every layout: ${replay.harmed} approved value(s) that were right would change`, replay };
    await this.db.query("update rules set scope = $2, last_replay = $3 where id = $1",
      [id, JSON.stringify(wider.scope), JSON.stringify({ ...replay, examples: undefined, at: new Date().toISOString() })]);
    await this.setState(id, "candidate", `widened to every layout of ${r.scope.issuer} by ${user.email}; a candidate again on the wider scope`, user.email);
    return { widened: true, reason: null, replay };
  }

  async retire(id: string, user: User) {
    await this.rule(id);
    await this.setState(id, "retired", `switched off by ${user.email}`, user.email);
    return { ok: true };
  }

  async restore(id: string, user: User) {
    await this.rule(id);
    await this.setState(id, "candidate", `switched back on by ${user.email}`, user.email);
    return { ok: true };
  }

  /** Promote a candidate when approvals, a second person and the replay bear it out. */
  async evaluate(id: string, by: string) {
    const r = await this.rule(id);
    if (r.state !== "candidate") return { promoted: false, reason: `the rule is ${r.state}` };
    const need = await this.setting("learning.rule_trusted_after_approved_docs", 3);
    const [{ docs, others }] = await this.db.query<{ docs: number; others: number }>(
      `select count(distinct d.id)::int as docs,
              count(distinct a.approved_by) filter (where a.approved_by <> $2)::int as others
       from rule_applications ra join documents d on d.id = ra.document_id and ra.read_no = d.read_no
       join approvals a on a.document_id = d.id
       where ra.rule_id = $1 and d.status = 'approved' and d.audit_of is null and a.created_at > $3`, [id, r.created_by, r.state_changed_at]);
    const secondPerson = others > 0 || (r.approved_by ?? []).some((p) => p !== r.created_by);
    let reason: string | null = null;
    if (docs < need) reason = `changed ${docs} of ${need} approved documents since it became a candidate`;
    else if (r.corrections > 0) reason = `${r.corrections} correction(s) against it`;
    else if (!secondPerson) reason = "only its author has approved its work; a second person must approve a document it changed, or the rule";
    if (!reason) {
      const replay = await this.replay(toRule(r));
      await this.db.query("update rules set last_replay = $2 where id = $1", [id, JSON.stringify({ ...replay, examples: undefined, at: new Date().toISOString() })]);
      if (replay.harmed) reason = `replay: ${replay.harmed} approved value(s) that were right would change`;
      else {
        await this.setState(id, "trusted", `trusted: changed ${docs} approved documents, no corrections, a second person, clean replay over ${replay.documents}`, by);
        return { promoted: true, reason: null };
      }
    }
    await this.db.query("update rules set state_reason = $2 where id = $1", [id, `candidate: ${reason}`]);
    return { promoted: false, reason };
  }

  /** Rules that changed the document's current read: approving it counts towards trusting them. */
  async onApproved(documentId: string, approver: string) {
    const rules = await this.db.query<{ rule_id: string }>(
      `select ra.rule_id from rule_applications ra join documents d on d.id = ra.document_id and ra.read_no = d.read_no
       where d.id = $1`, [documentId]);
    const out = [];
    for (const { rule_id } of rules) out.push({ rule: rule_id, ...(await this.evaluate(rule_id, approver)) });
    return out;
  }

  /** A correction to a value a rule touched on this read counts against the rule. */
  async onCorrected(documentId: string, valueRef?: string) {
    if (!valueRef) return;
    const hit = await this.db.query<{ rule_id: string }>(
      `select ra.rule_id from rule_applications ra join documents d on d.id = ra.document_id and ra.read_no = d.read_no
       where d.id = $1 and $2 = any(ra.touched)`, [documentId, valueRef]);
    const limit = await this.setting("learning.rule_retire_after_corrections", 2);
    for (const { rule_id } of hit) {
      const [r] = await this.db.query<{ corrections: number; state: State }>(
        "update rules set corrections = corrections + 1 where id = $1 and state <> 'retired' returning corrections, state", [rule_id]);
      if (!r || r.corrections < limit) continue;
      if (r.state === "trusted") await this.setState(rule_id, "candidate", `demoted: ${r.corrections} corrections to values it changed`, "system");
      else await this.setState(rule_id, "retired", `retired: ${r.corrections} corrections to values it changed while a candidate`, "system");
    }
  }
}
