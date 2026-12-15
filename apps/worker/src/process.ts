import { randomUUID } from "node:crypto";
import {
  allRefs, bankStatement, definitionOf, extractDocument, getValue, layoutProfileSchema, ruleSchema, type DocumentModel, type LayoutProfile,
  type Rule,
  loadOtherStatements, withOtherStatements,
} from "@verixel/core";
import { pool, q } from "./db.js";
import { judgeProfile, recordRead } from "./health.js";
import { aiEnabled, investigate, saveCandidate } from "./ai.js";
import { fetchDocumentModel, PasswordRequiredError } from "./parser.js";
import { getObject } from "./storage.js";

export interface ProcessJob {
  documentId: string;
  password?: string;
  /** Read with this layout profile (layout_profiles.id) instead of matching one. */
  profileId?: string;
}

/**
 * One document through the text-file pipeline: intake → document model → match profile → read →
 * check. Steps run in order inside one job; each is timed and logged on the document.
 * The quality gate and page identification come from the parser; OCR and second reading come later.
 */
export async function processDocument(job: ProcessJob) {
  const steps: { step: string; ms: number; outcome: string }[] = [];
  const timed = async <T>(step: string, fn: () => Promise<T>, outcome = "ok"): Promise<T> => {
    const t = Date.now();
    const r = await fn();
    steps.push({ step, ms: Date.now() - t, outcome });
    return r;
  };
  const finish = (status: string, extra: Record<string, unknown> = {}) =>
    q(`update documents set status = $2, steps = $3, decline_reason = $4, notes = $5, summary = $6,
         matched_profile_id = $7, fingerprint = $8,
         document_type_id = coalesce((select id from document_types where name = $9 order by version desc limit 1), document_type_id),
         updated_at = now() where id = $1`,
      [job.documentId, status, JSON.stringify(steps), extra.reason ?? null, extra.notes ?? [],
       extra.summary ? JSON.stringify(extra.summary) : null, extra.profileId ?? null, extra.fingerprint ?? null, extra.documentType ?? null]);

  await q("update documents set status = 'processing', updated_at = now() where id = $1", [job.documentId]);
  const [doc] = await q<{ file_id: string; storage_key: string; original_name: string }>(
    `select d.file_id, f.storage_key, f.original_name from documents d join files f on f.id = d.file_id where d.id = $1`,
    [job.documentId]);
  if (!doc) throw new Error(`document ${job.documentId} not found`);

  const bytes = await timed("intake", () => getObject(doc.storage_key));
  let model: DocumentModel;
  try {
    // The OCR engine is a setting (6.4): hosted parser default, or an engine on our own servers.
    const [engine] = await q<{ value: string | null }>("select value from settings where key = 'ocr.engine' order by version desc limit 1");
    model = await timed("document_model", () => fetchDocumentModel(bytes, doc.original_name, job.password, { ocrEngine: engine?.value ?? null }));
  } catch (e) {
    if (e instanceof PasswordRequiredError) {
      await q("update files set has_password = true where id = $1", [doc.file_id]);
      return finish("failed", { reason: "password required" });
    }
    throw e;
  }
  await timed("store_pages", () => storePages(doc.file_id, job.documentId, model));

  const profiles = await loadProfiles();
  const rules = await loadRules();
  const forced = job.profileId ? profiles.find((p) => p.id === job.profileId) : undefined;
  if (job.profileId && !forced) return finish("failed", { reason: "the chosen layout profile is retired or missing" });
  let run = await timed("read_and_check", async () =>
    extractDocument(model, profiles.map((p) => p.profile), "any", undefined, forced?.profile, rules));
  if (run.outcome === "declined") return finish("declined", { reason: run.reason, notes: run.notes });
  const matchedId = run.outcome === "read" ? run.profile.id : null;
  let profileId = forced?.id ?? profiles.find((p) => p.profile.id === matchedId)?.id;
  const notes: string[] = [];

  if (run.outcome === "new_layout") {
    if (!aiEnabled()) return finish("in_review", { reason: `new layout: ${run.reason}`, notes: run.notes });
    // Step 6: the investigator proposes a layout by element IDs; code applies it as a candidate.
    // It knows bank statements only; a layout of another type is mapped by hand.
    const inv = await timed("investigate", () => investigate(job.documentId, model));
    steps[steps.length - 1]!.outcome = inv.ok ? `proposed in ${inv.steps} tool calls` : "no layout";
    if (!inv.ok || !inv.profile) {
      return finish("in_review", {
        reason: `new layout: ${inv.reason ?? run.reason}`,
        notes: [...run.notes, ...inv.notes.map((n) => `investigator: ${n}`)],
      });
    }
    const saved = await saveCandidate(inv.profile, job.documentId, inv.notes);
    profileId = saved.id;
    notes.push(`layout proposed by the investigator as candidate ${saved.profile.id}`, ...inv.notes.map((n) => `investigator: ${n}`));
    run = await timed("read_and_check", async () => extractDocument(model, [], bankStatement, undefined, saved.profile, rules));
    if (run.outcome !== "read") return finish("in_review", { reason: `new layout: ${run.reason}`, notes: [...notes, ...run.notes] });
  }

  // Checks across statements (5.6): other statements of the same account already read.
  let read = run as Extract<typeof run, { outcome: "read" }>;
  const def = definitionOf(read.profile.documentType);
  if (def.pattern === "ledger") {
    const account = read.doc.fields.account_number?.value;
    const others = await loadOtherStatements(q, def, job.documentId, typeof account === "string" ? account : null);
    read = withOtherStatements(read, def, others);
  }
  run = read;
  await timed("store_values", () => storeValues(job.documentId, read));
  await finish("in_review", { notes: [...notes, ...run.notes], summary: run.summary, profileId, fingerprint: run.fingerprint, documentType: def.name });
  // Profile health (5.5): record this read as read, then judge the profile on its recent documents.
  if (profileId) {
    await recordRead(profileId, job.documentId, run.summary);
    await judgeProfile(profileId);
  }
}

/** Rules that are not retired; extraction applies the ones in scope for the matched layout. */
async function loadRules(): Promise<Rule[]> {
  const rows = await q<{ id: string; document_type: string; condition: unknown; action: unknown; scope: unknown; state: Rule["state"]; source_instruction: string | null }>(
    "select id, document_type, condition, action, scope, state, source_instruction from rules where state <> 'retired' order by created_at");
  return rows.map((r) => ruleSchema.parse({
    id: r.id, documentType: r.document_type, condition: r.condition, action: r.action, scope: r.scope,
    state: r.state, sourceInstruction: r.source_instruction,
  }));
}

async function loadProfiles(): Promise<{ id: string; profile: LayoutProfile }[]> {
  const rows = await q<{ id: string; profile: unknown; state: LayoutProfile["state"] }>(
    "select id, profile, state from layout_profiles where state <> 'retired'");
  // The table's state is the source of truth: a person may have promoted or demoted the profile.
  return rows.map((r) => ({ id: r.id, profile: { ...layoutProfileSchema.parse(r.profile), state: r.state } }));
}

async function storePages(fileId: string, documentId: string, model: DocumentModel) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("delete from pages where file_id = $1", [fileId]);
    for (const p of model.pages) {
      const { rows: [page] } = await client.query<{ id: string }>(
        `insert into pages (file_id, document_id, page_number, page_kind, text_layer_trust, width, height, quality_score, quality_detail)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [fileId, documentId, p.number, p.page_type ?? "unknown", p.text_layer, p.width ?? null, p.height ?? null,
         p.quality?.score ?? null,
         JSON.stringify({ text_layer_notes: p.text_layer_notes ?? [], page_type_reason: p.page_type_reason ?? null, quality: p.quality ?? null, text_check: p.text_check ?? null })]);
      const els = p.elements;
      if (!els.length) continue;
      await client.query(
        `insert into elements (page_id, id, kind, text, x0, y0, x1, y1, row_index, col_index, children, source)
         select $1, id, kind, text, x0, y0, x1, y1, row_index, col_index, children_json::text[], source
         from unnest($2::text[], $3::text[], $4::text[], $5::real[], $6::real[], $7::real[], $8::real[],
                     $9::int[], $10::int[], $11::text[], $12::text[])
           as t(id, kind, text, x0, y0, x1, y1, row_index, col_index, children_json, source)`,
        [page!.id, els.map((e) => e.id), els.map((e) => e.kind), els.map((e) => e.text),
         els.map((e) => e.x0 ?? null), els.map((e) => e.y0 ?? null), els.map((e) => e.x1 ?? null), els.map((e) => e.y1 ?? null),
         els.map((e) => e.row ?? null), els.map((e) => e.col ?? null),
         els.map((e) => (e.children?.length ? `{${e.children.join(",")}}` : null)), els.map((e) => e.source)]);
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

async function storeValues(documentId: string, run: Extract<ReturnType<typeof extractDocument>, { outcome: "read" }>) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    // A new read never overwrites an earlier one: it gets the next read number.
    const { rows: [d] } = await client.query<{ read_no: number }>(
      "update documents set read_no = read_no + 1 where id = $1 returning read_no", [documentId]);
    const readNo = d!.read_no;
    await client.query("delete from check_results where document_id = $1", [documentId]);
    const refs = allRefs(run.doc);
    const vals = refs.map((ref) => getValue(run.doc, ref)!);
    await client.query(
      `insert into extracted_values (document_id, read_no, value_ref, raw_text, value, grounding, grounding_page, status, status_reason, read_by, flags, second_reading)
       select $1, $11, ref, raw, val::jsonb, coalesce(string_to_array(grounding, ' '), '{}'), page, status, reason, $9,
              coalesce(string_to_array(flags, ' '), '{}'), second
       from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::int[], $7::text[], $8::text[], $10::text[], $12::text[])
         as t(ref, raw, val, grounding, page, status, reason, flags, second)`,
      [documentId, refs, vals.map((v) => v.raw ?? null), vals.map((v) => JSON.stringify(v.value ?? null)),
       vals.map((v) => v.grounding.join(" ") || null), vals.map((v) => v.page ?? null),
       refs.map((r) => run.statuses.get(r)!.status), refs.map((r) => run.statuses.get(r)!.reason),
       `profile:${run.profile.id}`, vals.map((v) => v.flags?.join(" ") || null), readNo, vals.map((v) => v.second ?? null)]);
    const runId = randomUUID();
    const rs = run.results;
    await client.query(
      `insert into check_results (document_id, run_id, check_id, outcome, covers, location, message)
       select $1, $2, check_id, outcome, coalesce(string_to_array(covers, ' '), '{}'), loc::jsonb, message
       from unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[]) as t(check_id, outcome, covers, loc, message)`,
      [documentId, runId, rs.map((r) => r.checkId), rs.map((r) => r.outcome), rs.map((r) => r.covers.join(" ") || null),
       rs.map((r) => (r.location ? JSON.stringify(r.location) : null)), rs.map((r) => r.message ?? null)]);
    // What each rule changed on this read: corrections to these values count against the rule.
    const byRule = new Map<string, typeof run.ruleChanges>();
    for (const c of run.ruleChanges) byRule.set(c.ruleId, [...(byRule.get(c.ruleId) ?? []), c]);
    for (const [ruleId, cs] of byRule) {
      await client.query(
        `insert into rule_applications (rule_id, document_id, read_no, changes, touched) values ($1,$2,$3,$4,$5)
         on conflict do nothing`,
        [ruleId, documentId, readNo, JSON.stringify(cs.map(({ row, action, description }) => ({ row, action, description }))),
         [...new Set(cs.flatMap((c) => c.refs))]]);
      await client.query("update rules set uses = uses + 1 where id = $1", [ruleId]);
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}
