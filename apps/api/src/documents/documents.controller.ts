import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { Db } from "../db/db";
import { PipelineQueue } from "../queue/pipeline-queue";

@Controller("documents")
export class DocumentsController {
  constructor(private readonly db: Db, private readonly queue: PipelineQueue) {}

  @Get()
  list() {
    return this.db.query(
      `select d.id, d.status, d.decline_reason, d.summary, d.created_at, d.updated_at, f.original_name, f.kind,
              p.profile->>'id' as profile
       from documents d join files f on f.id = d.file_id left join layout_profiles p on p.id = d.matched_profile_id
       order by d.created_at desc limit 200`);
  }

  @Get(":id")
  async get(@Param("id", ParseUUIDPipe) id: string) {
    const [doc] = await this.db.query(
      `select d.*, f.original_name, f.kind, f.sha256, p.profile->>'id' as profile, p.state as profile_state
       from documents d join files f on f.id = d.file_id left join layout_profiles p on p.id = d.matched_profile_id
       where d.id = $1`, [id]);
    if (!doc) throw new NotFoundException();
    const values = await this.db.query(
      `select distinct on (value_ref) value_ref, value_version, raw_text, value, grounding, grounding_page, status, status_reason, read_by
       from extracted_values where document_id = $1 order by value_ref, value_version desc`, [id]);
    const checks = await this.db.query(
      `select check_id, outcome, covers, location, message from check_results
       where document_id = $1 and outcome <> 'passed' order by created_at`, [id]);
    // Rows in order: row:<n>:<column>
    const fields: Record<string, unknown> = {};
    const rows: Record<string, unknown>[] = [];
    for (const v of values) {
      const [kind, a, b] = String(v.value_ref).split(":");
      if (kind === "field") fields[a] = v;
      else (rows[Number(a)] ??= {})[b] = v;
    }
    return { document: doc, fields, rows, problems: checks };
  }

  /** Run the pipeline again, e.g. after a password is supplied or a profile changed. */
  @Post(":id/reprocess")
  async reprocess(@Param("id", ParseUUIDPipe) id: string, @Body() body: { password?: string } = {}) {
    const [doc] = await this.db.query("select id from documents where id = $1", [id]);
    if (!doc) throw new NotFoundException();
    await this.db.query("update documents set status = 'received', updated_at = now() where id = $1", [id]);
    await this.queue.enqueue(id, body?.password);
    return { queued: true };
  }
}
