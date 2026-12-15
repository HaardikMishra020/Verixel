import { ConflictException, GoneException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import {
  allRefs, correctedValue, definitionOf, DEFAULT_CHECK_SETTINGS, documentFromStored, loadOtherStatements, getValue,
  modelFromStored, recheck, suggestRepairs, type DocumentModel, type RepairSuggestion, type Element, type ExtractedDocument, type StoredPage, type StoredValue,
} from "@verixel/core";
import type { PoolClient } from "pg";
import { Db } from "../db/db";
import { Storage } from "../storage/storage";
import type { User } from "../auth/auth.service";

/** A document's type: set by the worker from the layout profile that read it; statements before that. */
export const defOf = (doc: { document_type?: string | null }) => definitionOf(doc.document_type ?? "bank_statement");

export interface DocRow {
  id: string;
  purged_at: string | null;
  document_type: string | null;
  status: string;
  file_id: string;
  kind: DocumentModel["kind"];
  original_name: string;
  storage_key: string;
  mime_type: string | null;
  profile: string | null;
  profile_state: "trusted" | "candidate" | "retired" | null;
  [k: string]: unknown;
}

export interface ValueRow extends StoredValue {
  id: string;
  value_version: number;
  status: string;
  status_reason: string | null;
  read_by: string;
}

export interface Box { page: number; x0: number; y0: number; x1: number; y1: number }

@Injectable()
export class DocumentsService {
  constructor(private readonly db: Db, private readonly storage: Storage) {}

  // ── Loading ──────────────────────────────────────────────────────────────

  async loadDoc(id: string, client?: PoolClient): Promise<DocRow> {
    const run = client ? client.query.bind(client) : this.db.pool.query.bind(this.db.pool);
    const { rows: [doc] } = await run(
      `select d.*, f.original_name, f.kind, f.sha256, f.storage_key, f.mime_type, f.purged_at,
              p.profile->>'id' as profile, p.state as profile_state, t.name as document_type
       from documents d join files f on f.id = d.file_id left join layout_profiles p on p.id = d.matched_profile_id
       left join document_types t on t.id = d.document_type_id
       where d.id = $1`, [id]);
    if (!doc) throw new NotFoundException("document not found");
    return doc as DocRow;
  }

  async loadValues(id: string, client?: PoolClient): Promise<ValueRow[]> {
    const run = client ? client.query.bind(client) : this.db.pool.query.bind(this.db.pool);
    const { rows } = await run(
      `select distinct on (value_ref) id, value_ref, value_version, raw_text, value, grounding, grounding_page,
              status, status_reason, read_by, flags, second_reading
       from extracted_values
       where document_id = $1 and read_no = (select read_no from documents where id = $1)
       order by value_ref, value_version desc`, [id]);
    return rows as ValueRow[];
  }

  async loadModel(doc: DocRow): Promise<DocumentModel> {
    const pages = await this.db.query<StoredPage & { id: string }>(
      `select id, page_number, width, height, text_layer_trust, page_kind from pages where file_id = $1 order by page_number`, [doc.file_id]);
    const els = await this.db.query<Element & { page_id: string; row_index: number | null; col_index: number | null }>(
      `select page_id, id, kind, text, x0, y0, x1, y1, row_index, col_index, children, source
       from elements where page_id = any($1::uuid[])`, [pages.map((p) => p.id)]);
    const byPage = new Map<string, Element[]>();
    for (const e of els) {
      const list = byPage.get(e.page_id) ?? [];
      list.push({ ...e, row: e.row_index, col: e.col_index, children: e.children ?? undefined });
      byPage.set(e.page_id, list);
    }
    // Keep the parser's order: lines top to bottom.
    return modelFromStored(doc.kind, pages.map((p) => ({ ...p, elements: (byPage.get(p.id) ?? []).sort(elementSort) })));
  }

  private profileState(doc: DocRow): ExtractedDocument["profileState"] {
    return doc.profile_state === "trusted" ? "trusted" : doc.profile_state ? "candidate" : "none";
  }

  // ── View ─────────────────────────────────────────────────────────────────

  async view(id: string) {
    const doc = await this.loadDoc(id);
    const def = defOf(doc);
    const values = await this.loadValues(id);
    const model = await this.loadModel(doc);
    const elements = new Map<string, { el: Element; page: number }>();
    for (const p of model.pages) for (const e of p.elements) elements.set(e.id, { el: e, page: p.number });

    const boxOf = (grounding: string[]): Box | null => {
      const hits = grounding.map((g) => elements.get(g)).filter((h) => h && h.el.x0 != null);
      if (!hits.length) return null;
      const page = hits[0]!.page;
      const same = hits.filter((h) => h!.page === page).map((h) => h!.el);
      return { page, x0: Math.min(...same.map((e) => e.x0!)), y0: Math.min(...same.map((e) => e.y0!)),
               x1: Math.max(...same.map((e) => e.x1!)), y1: Math.max(...same.map((e) => e.y1!)) };
    };

    const fields: Record<string, unknown> = {};
    const rows: Record<string, unknown>[] = [];
    for (const v of values) {
      const out = { ...v, box: boxOf(v.grounding) };
      const [kind, a, b] = v.value_ref.split(":");
      if (kind === "field") fields[a!] = out;
      else (rows[Number(a)] ??= {})[b!] = out;
    }
    const problems = await this.db.query(
      `select check_id, outcome, covers, location, message from check_results
       where document_id = $1 and outcome in ('failed','could_not_run','attention') order by created_at`, [id]);
    const corrections = await this.db.query(
      `select value_ref, from_value, to_value, method, reason, not_on_page, corrected_by, created_at
       from corrections where document_id = $1 order by created_at desc`, [id]);
    const [approval] = await this.db.query(
      "select approved_by, accepted_failures, versions, created_at from approvals where document_id = $1 order by created_at desc limit 1", [id]);
    const repairs = doc.status === "in_review" ? await this.openRepairs(doc, values, model) : [];
    // audit_of stays on the server: a reviewer must not tell a known-answer copy apart.
    const { storage_key: _k, audit_of: _a, ...document } = doc as DocRow & { audit_of?: string | null };
    return {
      repairs,
      document,
      definition: {
        name: def.name, version: def.version, fields: Object.keys(def.fields), columns: Object.keys(def.table?.columns ?? {}),
        types: Object.fromEntries([...Object.entries(def.fields), ...Object.entries(def.table?.columns ?? {})].map(([k, v]) => [k, v.type])),
      },
      pages: model.pages.map((p) => ({ number: p.number, width: p.width, height: p.height, text_layer: p.text_layer })),
      fields, rows: rows.map((r) => r ?? {}), problems, corrections, approval: approval ?? null,
    };
  }

  async file(id: string) {
    const doc = await this.loadDoc(id);
    if (doc.purged_at) throw new GoneException(`the original was deleted on ${new Date(doc.purged_at).toISOString().slice(0, 10)} under the upload retention setting; its values are kept`);
    return { bytes: await this.storage.get(doc.storage_key), name: doc.original_name, mime: doc.mime_type ?? "application/octet-stream" };
  }

  /** The page words, for sheets (no page image) and for drawing on the page. */
  async elements(id: string, page: number) {
    const doc = await this.loadDoc(id);
    return this.db.query(
      `select e.id, e.kind, e.text, e.x0, e.y0, e.x1, e.y1, e.row_index as row, e.col_index as col
       from elements e join pages p on p.id = e.page_id
       where p.file_id = $1 and p.page_number = $2 and e.kind <> 'line'`, [doc.file_id, page]);
  }

  // ── Re-check ─────────────────────────────────────────────────────────────

  /** Rebuild the document from its latest values, run every check, store statuses and results. */
  private async recheckAndStore(client: PoolClient, doc: DocRow, model: DocumentModel) {
    const def = defOf(doc);
    const values = await this.loadValues(doc.id, client);
    const extracted = documentFromStored(def, values, this.profileState(doc));
    const before = new Map(values.map((v) => [v.value_ref, v.status]));
    const tolerance = await this.setting("checks.money_tolerance_paise", DEFAULT_CHECK_SETTINGS.tolerancePaise);
    const account = extracted.fields.account_number?.value;
    const others = def.pattern === "ledger"
      ? await loadOtherStatements((sql, params) => this.db.query(sql, params), def, doc.id, typeof account === "string" ? account : null)
      : [];
    const r = recheck(extracted, def, model, { tolerancePaise: tolerance }, others);
    const changed: { ref: string; from: string; to: string }[] = [];
    for (const v of values) {
      const s = r.statuses.get(v.value_ref);
      if (!s) continue;
      if (s.status !== v.status || s.reason !== v.status_reason) {
        await client.query("update extracted_values set status = $2, status_reason = $3 where id = $1", [v.id, s.status, s.reason]);
      }
      if (s.status !== before.get(v.value_ref)) changed.push({ ref: v.value_ref, from: before.get(v.value_ref)!, to: s.status });
    }
    await client.query("delete from check_results where document_id = $1", [doc.id]);
    const runId = randomUUID();
    for (const c of r.results) {
      if (c.outcome === "passed") continue; // passing results are re-derived on demand; keep problems
      await client.query(
        `insert into check_results (document_id, run_id, check_id, outcome, covers, location, message) values ($1,$2,$3,$4,$5,$6,$7)`,
        [doc.id, runId, c.checkId, c.outcome, c.covers, c.location ? JSON.stringify(c.location) : null, c.message ?? null]);
    }
    await client.query("update documents set summary = $2, updated_at = now() where id = $1", [doc.id, JSON.stringify(r.summary)]);
    return { summary: r.summary, changed, statuses: r.statuses };
  }

  private async setting(key: string, fallback: number) {
    const [r] = await this.db.query<{ value: unknown }>("select value from settings where key = $1 order by version desc limit 1", [key]);
    return r ? Number(r.value) : fallback;
  }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.db.pool.connect();
    try {
      await client.query("begin");
      const r = await fn(client);
      await client.query("commit");
      return r;
    } catch (e) {
      await client.query("rollback");
      throw e;
    } finally {
      client.release();
    }
  }

  // ── Repair suggestions ───────────────────────────────────────────────────

  /** What a suggestion does, so the same suggestion is recognised on every visit. */
  private signature(s: RepairSuggestion) {
    return s.insertRow
      ? `${s.kind}:${s.insertRow.at}:${s.insertRow.lineId}`
      : `${s.kind}:${s.changes.map((c) => `${c.ref}=${c.after.raw ?? ""}`).join(",")}`;
  }

  private async currentRepairs(doc: DocRow, values: ValueRow[], model: DocumentModel) {
    const def = defOf(doc);
    const extracted = documentFromStored(def, values, this.profileState(doc));
    const tolerance = await this.setting("checks.money_tolerance_paise", DEFAULT_CHECK_SETTINGS.tolerancePaise);
    return suggestRepairs(extracted, def, { model, settings: { tolerancePaise: tolerance } });
  }

  /** Suggestions that apply to the values as they stand, minus the ones a reviewer dismissed. */
  private async openRepairs(doc: DocRow, values: ValueRow[], model: DocumentModel) {
    const current = await this.currentRepairs(doc, values, model);
    if (!current.length) return [];
    const readNo = (doc.read_no as number | undefined) ?? 1;
    for (const s of current) {
      await this.db.query(
        `insert into repair_suggestions (document_id, read_no, signature, check_id, kind, before, after, explanation, fixes, suggestion)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (document_id, read_no, signature) do nothing`,
        [doc.id, readNo, this.signature(s), s.fixes[0]?.split("@")[0] ?? "", s.kind,
         JSON.stringify(s.changes.map((c) => ({ ref: c.ref, ...c.before }))),
         JSON.stringify(s.insertRow ? { insertRow: s.insertRow } : s.changes.map((c) => ({ ref: c.ref, ...c.after }))),
         s.explanation, s.fixes, JSON.stringify(s)]);
    }
    const rows = await this.db.query<{ id: string; signature: string; state: string }>(
      `select id, signature, state from repair_suggestions where document_id = $1 and read_no = $2`, [doc.id, readNo]);
    const bySig = new Map(rows.map((r) => [r.signature, r]));
    return current.flatMap((s) => {
      const row = bySig.get(this.signature(s));
      return row && row.state === "open" ? [{ id: row.id, ...s }] : [];
    });
  }

  async decideRepair(id: string, repairId: string, user: User, accept: boolean) {
    const doc = await this.loadDoc(id);
    const def = defOf(doc);
    if (doc.status !== "in_review") throw new ConflictException(`a ${doc.status} document cannot be changed`);
    const [row] = await this.db.query<{ signature: string; state: string; read_no: number }>(
      "select signature, state, read_no from repair_suggestions where id = $1 and document_id = $2", [repairId, id]);
    if (!row) throw new NotFoundException("no such suggestion");
    if (row.state !== "open") throw new ConflictException(`this suggestion was already ${row.state}`);
    if (!accept) {
      await this.db.query("update repair_suggestions set state = 'dismissed', decided_by = $2, decided_at = now() where id = $1", [repairId, user.email]);
      return { state: "dismissed" };
    }
    // Recompute: accept only a suggestion that still applies to the values as they are now.
    const model = await this.loadModel(doc);
    const s = (await this.currentRepairs(doc, await this.loadValues(id), model)).find((x) => this.signature(x) === row.signature);
    if (!s) throw new ConflictException("this suggestion no longer applies: the values changed since it was made");

    return this.tx(async (client) => {
      const values = await this.loadValues(id, client);
      const latest = new Map(values.map((v) => [v.value_ref, v]));
      const readBy = `repair:${user.email}`;
      const write = async (ref: string, v: { raw: string | null; value: unknown; grounding: string[]; page?: number | null }) => {
        await client.query(
          `insert into extracted_values (document_id, read_no, value_ref, value_version, raw_text, value, grounding, grounding_page,
                                         status, status_reason, read_by, flags)
           values ($1,(select read_no from documents where id = $1),$2,$3,$4,$5,$6,$7,'needs_look','repaired; checks pending',$8,'{}')`,
          [id, ref, (latest.get(ref)?.value_version ?? 0) + 1, v.raw, JSON.stringify(v.value ?? null), v.grounding,
           v.page ?? null, readBy]);
      };
      const corrected: string[] = [];
      for (const c of s.changes) {
        const other = s.kind === "swapped_dr_cr" ? latest.get(s.changes.find((x) => x !== c)!.ref) : undefined;
        await write(c.ref, { ...c.after, page: other?.grounding_page ?? latest.get(c.ref)?.grounding_page ?? null });
        await client.query(
          `insert into corrections (document_id, value_ref, from_value, to_value, method, reason, not_on_page, corrected_by, corrected_by_user)
           values ($1,$2,$3,$4,'repair',$5,$6,$7,$8)`,
          [id, c.ref, JSON.stringify(c.before), JSON.stringify({ raw: c.after.raw, value: c.after.value }), s.explanation,
           c.after.grounding.length === 0 && c.after.value != null, user.email, user.id]);
        corrected.push(c.ref);
      }
      if (s.insertRow) {
        // Insert a row: every row from there on moves down one; each move is a new version of its cells.
        const extracted = documentFromStored(def, values, this.profileState(doc));
        const rows = [...extracted.rows];
        rows.splice(s.insertRow.at, 0, s.insertRow.row);
        for (let k = s.insertRow.at; k < rows.length; k++) {
          const now = rows[k]!;
          const was = extracted.rows[k] ?? {};
          for (const col of new Set([...Object.keys(now), ...Object.keys(was)])) {
            const v = now[col];
            await write(`row:${k}:${col}`, v ? { raw: v.raw ?? null, value: v.value, grounding: v.grounding, page: v.page ?? null }
                                              : { raw: null, value: null, grounding: [] });
          }
        }
        await client.query(
          `insert into corrections (document_id, value_ref, from_value, to_value, method, reason, not_on_page, corrected_by, corrected_by_user)
           values ($1,$2,null,$3,'repair',$4,false,$5,$6)`,
          [id, `row:${s.insertRow.at}`, JSON.stringify(s.insertRow.row), s.explanation, user.email, user.id]);
        corrected.push(`row:${s.insertRow.at}:balance`);
      }
      await client.query("update repair_suggestions set state = 'accepted', decided_by = $2, decided_at = now() where id = $1", [repairId, user.email]);
      const result = await this.recheckAndStore(client, doc, model);
      return { state: "accepted", summary: result.summary, changed: result.changed, corrected };
    });
  }

  // ── Corrections ──────────────────────────────────────────────────────────

  async correct(id: string, user: User, input: { value_ref?: string; raw?: string; not_on_page?: boolean; reason?: string }) {
    if (!input.value_ref || input.raw === undefined) throw new UnprocessableEntityException("value_ref and raw are required");
    const doc = await this.loadDoc(id);
    const def = defOf(doc);
    if (doc.status === "approved") throw new ConflictException("approved documents are locked");
    const model = await this.loadModel(doc);
    const values = await this.loadValues(id);
    const extracted = documentFromStored(def, values, this.profileState(doc));
    if (!allRefs(extracted).includes(input.value_ref) && !this.isKnownRef(input.value_ref, extracted)) {
      throw new UnprocessableEntityException(`unknown value ${input.value_ref}`);
    }
    const prevRow = values.find((v) => v.value_ref === input.value_ref);
    const prev = getValue(extracted, input.value_ref);
    const r = correctedValue(input.value_ref, { raw: input.raw, notOnPage: input.not_on_page, reason: input.reason }, def, model, prev);
    if (!r.ok) throw new UnprocessableEntityException(r.reason);

    return this.tx(async (client) => {
      await client.query(
        `insert into extracted_values (document_id, read_no, value_ref, value_version, raw_text, value, grounding, grounding_page,
                                       status, status_reason, read_by, flags)
         values ($1,(select read_no from documents where id = $1),$2,$3,$4,$5,$6,$7,'needs_look','corrected; checks pending',$8,'{}')`,
        [id, input.value_ref, (prevRow?.value_version ?? 0) + 1, r.value.raw ?? null, JSON.stringify(r.value.value ?? null),
         r.value.grounding, r.value.page ?? null, `correction:${user.email}`]);
      await client.query(
        `insert into corrections (document_id, value_ref, from_value, to_value, method, reason, not_on_page, corrected_by, corrected_by_user)
         values ($1,$2,$3,$4,'edit',$5,$6,$7,$8)`,
        [id, input.value_ref, JSON.stringify({ raw: prev?.raw ?? null, value: prev?.value ?? null }),
         JSON.stringify({ raw: r.value.raw ?? null, value: r.value.value ?? null }), input.reason ?? null,
         !!input.not_on_page && r.value.grounding.length === 0, user.email, user.id]);
      const result = await this.recheckAndStore(client, doc, model);
      return { summary: result.summary, changed: result.changed };
    });
  }

  /** A row cell that is empty is still a value a reviewer may fill in. */
  private isKnownRef(ref: string, doc: ExtractedDocument) {
    const def = definitionOf(doc.documentType);
    const [kind, a, b] = ref.split(":");
    if (kind === "field") return a! in def.fields;
    return kind === "row" && Number(a) < doc.rows.length && !!def.table?.columns[b!];
  }

  // ── Approval ─────────────────────────────────────────────────────────────

  async approve(id: string, user: User, accepted: { value_ref: string; reason: string }[] = []) {
    const doc = await this.loadDoc(id);
    const def = defOf(doc);
    if (doc.status === "approved") throw new ConflictException("already approved");
    if (doc.status !== "in_review") throw new ConflictException(`a ${doc.status} document cannot be approved`);
    const model = await this.loadModel(doc);
    return this.tx(async (client) => {
      const { statuses, summary } = await this.recheckAndStore(client, doc, model);
      const failed = [...statuses].filter(([, s]) => s.status === "check_failed").map(([ref]) => ref);
      const reasons = new Map(accepted.filter((a) => a.reason?.trim()).map((a) => [a.value_ref, a.reason.trim()]));
      const unaccepted = failed.filter((ref) => !reasons.has(ref));
      if (unaccepted.length) {
        throw new ConflictException({ message: "values with failed checks need a reason to be accepted", values: unaccepted });
      }
      const rate = await this.setting("review.audit_sample_rate", 0.05);
      const versions = {
        definition: { name: def.name, version: def.version },
        profile: doc.profile ? { id: doc.profile, state: doc.profile_state } : null,
        checks: { tolerancePaise: await this.setting("checks.money_tolerance_paise", 0) },
        // AI never reads values; it may have proposed the layout that did.
        models: await client.query(
          `select distinct purpose, provider, model, prompt_version from model_calls where document_id = $1 and error is null`, [id])
          .then((r) => r.rows),
        engine: "@verixel/core 0.1.0",
      };
      await client.query(
        `insert into approvals (document_id, approved_by, approved_by_user, accepted_failures, versions, is_audit_sample)
         values ($1,$2,$3,$4,$5,$6)`,
        [id, user.email, user.id, JSON.stringify(failed.map((ref) => ({ value_ref: ref, reason: reasons.get(ref) }))),
         JSON.stringify(versions), Math.random() < rate]);
      await client.query("update documents set status = 'approved', updated_at = now() where id = $1", [id]);
      return { approved: true, summary };
    });
  }

  // ── Export ───────────────────────────────────────────────────────────────

  async exportData(id: string) {
    const doc = await this.loadDoc(id);
    const def = defOf(doc);
    if (doc.status !== "approved") throw new ConflictException("export is released when the document is approved");
    const values = await this.loadValues(id);
    const extracted = documentFromStored(def, values, this.profileState(doc));
    return { doc, extracted, columns: Object.keys(def.table?.columns ?? {}), fields: Object.keys(def.fields) };
  }
}

/** Parser order: page words are numbered top to bottom (p1-w0001), lines likewise (p1-l001). */
function elementSort(a: Element, b: Element) {
  const key = (e: Element) => {
    const m = e.id.match(/-(w|l)(\d+)$/);
    if (!m) return [0, e.row ?? 0, e.col ?? 0] as const;
    return [m[1] === "w" ? 1 : 2, Number(m[2]), 0] as const;
  };
  const ka = key(a), kb = key(b);
  for (let i = 0; i < 3; i++) if (ka[i] !== kb[i]) return (ka[i] as number) - (kb[i] as number);
  return 0;
}
