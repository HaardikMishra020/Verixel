import { ConflictException, Injectable, UnprocessableEntityException } from "@nestjs/common";
import {
  extractDocument, findKnownLabels, layoutProfileSchema, linesOf, mappingFromProfile, profileFromMapping,
  toExtractionOutput, type LayoutMapping, type LayoutProfile,
} from "@verixel/core";
import { Db } from "../db/db";
import { PipelineQueue } from "../queue/pipeline-queue";
import type { User } from "../auth/auth.service";
import { defOf, DocumentsService } from "./documents.service";
import { knownAliases } from "../learning/aliases";


/**
 * Map on the page: a reviewer names the columns and header labels of a layout. The mapping becomes a
 * candidate profile (narrow: this issuer and layout), is tried on this document first, and on save
 * the whole document is read again with it.
 */
@Injectable()
export class LayoutService {
  constructor(private readonly db: Db, private readonly docs: DocumentsService, private readonly queue: PipelineQueue) {}

  private async currentProfile(id: string): Promise<{ id: string; profile: LayoutProfile } | null> {
    const [r] = await this.db.query<{ id: string; profile: unknown; state: LayoutProfile["state"] }>(
      `select p.id, p.profile, p.state from documents d join layout_profiles p on p.id = d.matched_profile_id where d.id = $1`, [id]);
    return r ? { id: r.id, profile: { ...layoutProfileSchema.parse(r.profile), state: r.state } } : null;
  }

  async get(id: string) {
    const doc = await this.docs.loadDoc(id);
    const def = defOf(doc);
    const current = await this.currentProfile(id);
    const model = await this.docs.loadModel(doc);
    // The first lines of page 1 help the reviewer name the issuer.
    const firstLines = linesOf(model).filter((l) => l.page === model.pages[0]?.number).slice(0, 4).map((l) => l.text);
    return {
      profile: current ? { id: current.profile.id, state: current.profile.state, source: current.profile.source } : null,
      mapping: current ? mappingFromProfile(current.profile) : null,
      firstLines,
      columns: [...Object.keys(def.table?.columns ?? {}), "amount", "type"],
      fields: Object.keys(def.fields),
      // Labels learned from other layouts that occur on this page: a head start for mapping it.
      known: current ? [] : findKnownLabels(model, await knownAliases(this.db, def.name)),
    };
  }

  private build(mapping: LayoutMapping, def: ReturnType<typeof defOf>, base?: LayoutProfile) {
    const r = profileFromMapping(mapping, def, { base });
    if (!r.ok) throw new UnprocessableEntityException({ message: r.errors.join("; "), errors: r.errors });
    return r.profile;
  }

  /** Try the mapping on this document without saving anything. */
  async preview(id: string, mapping: LayoutMapping) {
    const doc = await this.docs.loadDoc(id);
    const def = defOf(doc);
    const current = await this.currentProfile(id);
    const profile = this.build(mapping, def, current?.profile);
    const model = await this.docs.loadModel(doc);
    const run = extractDocument(model, [], def, undefined, profile);
    if (run.outcome !== "read") return { outcome: run.outcome, reason: run.reason, notes: run.notes };
    const out = toExtractionOutput(doc.id, run.doc, run.statuses);
    return {
      outcome: "read",
      rows: run.doc.rows.length,
      summary: run.summary,
      headerFound: run.fingerprint !== null,
      fields: Object.fromEntries(Object.entries(out.fields).map(([k, v]) => [k, v.value])),
      sample: out.rows.slice(0, 5).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.value]))),
      // What fails, in words, so the reviewer can fix the mapping before saving it.
      failures: run.results.filter((r) => r.outcome === "failed").slice(0, 10)
        .map((r) => ({ check: r.checkId, message: r.message ?? "", values: r.covers.slice(0, 4) })),
      notes: run.notes.slice(0, 20),
    };
  }

  /** Save the mapping as a candidate profile and read the whole document again with it. */
  async save(id: string, user: User, mapping: LayoutMapping) {
    const doc = await this.docs.loadDoc(id);
    const def = defOf(doc);
    if (doc.status === "approved") throw new ConflictException("approved documents are locked");
    const current = await this.currentProfile(id);
    const preview = await this.preview(id, mapping);
    if (preview.outcome !== "read" || !preview.headerFound) {
      throw new UnprocessableEntityException("this mapping does not find the table header on the page; check the column labels");
    }
    // Same issuer and layout → next version of the mapped profile; never edits a profile in place.
    const baseId = `${mapping.issuer.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")}-mapped`;
    const [{ n }] = await this.db.query<{ n: number }>(
      "select count(*)::int as n from layout_profiles where profile->>'id' like $1", [`${baseId}-v%`]);
    const profile = { ...this.build(mapping, def, current?.profile), id: `${baseId}-v${n + 1}`, layoutVersion: n + 1 };
    const [row] = await this.db.query<{ id: string }>(
      `insert into layout_profiles (document_type, fingerprint, version, profile, scope, state, source)
       values ($1, '', $2, $3, $4, 'candidate', 'map-correction') returning id`,
      [def.name, profile.layoutVersion, JSON.stringify(profile),
       JSON.stringify({ issuer: profile.issuer, layoutVersion: profile.layoutVersion, fromDocument: id })]);
    await this.db.query(
      `insert into corrections (document_id, method, from_value, to_value, reason, corrected_by, corrected_by_user, learned_item)
       values ($1, 'map', $2, $3, 'layout mapped on the page', $4, $5, $6)`,
      [id, JSON.stringify(current ? { profile: current.profile.id } : null), JSON.stringify(mapping), user.email, user.id,
       JSON.stringify({ kind: "layout_profile", id: profile.id, state: "candidate" })]);
    await this.db.query("update documents set status = 'received', updated_at = now() where id = $1", [id]);
    await this.queue.enqueue(id, undefined, row!.id);
    return { profile: profile.id, queued: true };
  }
}
