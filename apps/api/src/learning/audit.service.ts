import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { User } from "../auth/auth.service";
import { Db } from "../db/db";
import { PipelineQueue } from "../queue/pipeline-queue";

interface AuditRow { document_id: string; source_document_id: string; answers: Record<string, unknown>; result: string; mistakes: Mistake[] }
interface Mistake { value_ref: string; answer: unknown; given: unknown; by: string; when: string; at: "correction" | "approval" }

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Known-answer audits (build plan 5.3). An admin picks an approved document; a copy of it goes into
 * the review queue, unmarked, and the source's approved values are the answers. When a reviewer
 * changes a value of the copy away from its answer, or approves the copy with a value that differs
 * from its answer, the mistake is recorded, shown on the Learning page, and the reviewer's recent
 * corrections are held back: they stop teaching (examples and rules they produced go back to
 * candidate, and their new corrections teach nothing) until an admin clears the hold.
 * Audit copies never count for learning, replays or checks across statements.
 */
@Injectable()
export class AuditService {
  private readonly log = new Logger("audits");
  constructor(private readonly db: Db, private readonly queue: PipelineQueue) {}

  private async setting(key: string, fallback: number) {
    const [r] = await this.db.query<{ value: unknown }>("select value from settings where key = $1 order by version desc limit 1", [key]);
    return r ? Number(r.value) : fallback;
  }

  private async latestValues(documentId: string) {
    const rows = await this.db.query<{ value_ref: string; value: unknown }>(
      `select distinct on (value_ref) value_ref, value from extracted_values
       where document_id = $1 and read_no = (select read_no from documents where id = $1)
       order by value_ref, value_version desc`, [documentId]);
    return new Map(rows.map((r) => [r.value_ref, r.value]));
  }

  async item(documentId: string): Promise<AuditRow | null> {
    const [r] = await this.db.query<AuditRow>("select * from audit_items where document_id = $1", [documentId]);
    return r ?? null;
  }

  /** Is this document an audit copy? (Learning ignores them.) */
  async isAudit(documentId: string) {
    const [r] = await this.db.query<{ audit_of: string | null }>("select audit_of from documents where id = $1", [documentId]);
    return !!r?.audit_of;
  }

  /** Does this reviewer have an active hold? Their corrections teach nothing while it lasts. */
  async isHeld(email: string) {
    const [r] = await this.db.query("select 1 from reviewer_holds where user_email = $1 and cleared_at is null limit 1", [email]);
    return !!r;
  }

  async create(sourceId: string, user: User) {
    const [src] = await this.db.query<{ file_id: string; status: string; audit_of: string | null; purged_at: string | null }>(
      "select d.file_id, d.status, d.audit_of, f.purged_at from documents d join files f on f.id = d.file_id where d.id = $1", [sourceId]);
    if (!src) throw new NotFoundException("document not found");
    if (src.purged_at) throw new BadRequestException("its original was deleted under the upload retention setting, so it cannot be read again");
    if (src.status !== "approved") throw new BadRequestException("only an approved document has known answers");
    if (src.audit_of) throw new BadRequestException("this is already an audit copy");
    const answers = Object.fromEntries(await this.latestValues(sourceId));
    if (!Object.keys(answers).length) throw new BadRequestException("the document has no values");
    const [copy] = await this.db.query<{ id: string }>(`insert into documents (file_id, audit_of, document_type_id)
       select $1, $2, document_type_id from documents where id = $2 returning id`, [src.file_id, sourceId]);
    await this.db.query("insert into audit_items (document_id, source_document_id, answers, created_by) values ($1, $2, $3, $4)",
      [copy!.id, sourceId, JSON.stringify(answers), user.email]);
    await this.queue.enqueue(copy!.id);
    this.log.log(`audit copy ${copy!.id} of ${sourceId} by ${user.email}`);
    return { document_id: copy!.id, answers: Object.keys(answers).length };
  }

  /** After a correction on any document: on an audit copy, a value moved away from its answer is a mistake. */
  async onCorrected(documentId: string, valueRef: string | undefined, user: User) {
    if (!valueRef) return;
    const a = await this.item(documentId);
    if (!a || !(valueRef in a.answers)) return;
    const given = (await this.latestValues(documentId)).get(valueRef);
    if (same(given, a.answers[valueRef])) return;
    await this.mistakes(a, [{ value_ref: valueRef, answer: a.answers[valueRef], given, by: user.email, when: new Date().toISOString(), at: "correction" }], user.email);
  }

  /** After an approval: on an audit copy, every value is compared with its answer. */
  async onApproved(documentId: string, user: User) {
    const a = await this.item(documentId);
    if (!a) return null;
    const now = await this.latestValues(documentId);
    const wrong: Mistake[] = Object.entries(a.answers)
      .filter(([ref, answer]) => now.has(ref) && !same(now.get(ref), answer))
      .map(([ref, answer]) => ({ value_ref: ref, answer, given: now.get(ref), by: user.email, when: new Date().toISOString(), at: "approval" as const }));
    // Mistakes already recorded at correction time are not counted twice.
    const fresh = wrong.filter((w) => !a.mistakes.some((m) => m.value_ref === w.value_ref && same(m.given, w.given)));
    if (fresh.length) await this.mistakes(a, fresh, user.email);
    const failed = a.mistakes.length + fresh.length > 0;
    await this.db.query("update audit_items set result = $2, reviewed_by = $3, finished_at = now() where document_id = $1",
      [documentId, failed ? "failed" : "passed", user.email]);
    return { audit: failed ? "failed" : "passed" };
  }

  private async mistakes(a: AuditRow, list: Mistake[], email: string) {
    await this.db.query("update audit_items set mistakes = mistakes || $2::jsonb, result = 'failed' where document_id = $1",
      [a.document_id, JSON.stringify(list)]);
    a.mistakes.push(...list);
    await this.hold(email, `${list.length} value(s) on a known-answer document differ from the approved answer (${list.map((m) => m.value_ref).join(", ")})`, a.document_id);
  }

  /**
   * Hold back a reviewer's recent corrections (audit.holdback_days, 14): they are marked held, the
   * examples they produced and the rules this reviewer wrote go back to candidate.
   */
  private async hold(email: string, reason: string, auditDocumentId: string) {
    const days = await this.setting("audit.holdback_days", 14);
    const held = await this.db.query<{ id: string }>(
      `update corrections set held = true
       where corrected_by = $1 and created_at > now() - make_interval(days => $2::int) and not held returning id`, [email, days]);
    const why = `held back: ${email} made a mistake on a known-answer document`;
    await this.db.query(
      `update examples set state = 'candidate', state_reason = $2, state_changed_by = 'system', state_changed_at = now()
       where state = 'trusted' and correction_id in (select id from corrections where corrected_by = $1 and held)`, [email, why]);
    await this.db.query(
      `update rules set state = 'candidate', state_reason = $2, state_changed_by = 'system', state_changed_at = now()
       where state = 'trusted' and created_by = $1 and created_at > now() - make_interval(days => $3::int)`, [email, why, days]);
    const [active] = await this.db.query<{ id: string }>("select id from reviewer_holds where user_email = $1 and cleared_at is null", [email]);
    if (active) {
      await this.db.query("update reviewer_holds set held_corrections = held_corrections + $2 where id = $1", [active.id, held.length]);
    } else {
      await this.db.query("insert into reviewer_holds (user_email, reason, audit_document_id, held_corrections) values ($1, $2, $3, $4)",
        [email, reason, auditDocumentId, held.length]);
    }
    this.log.warn(`hold on ${email}: ${held.length} correction(s) held back`);
  }

  /** A held reviewer's new correction is marked held as it is made. */
  async markHeld(documentId: string, email: string) {
    await this.db.query(
      `update corrections set held = true where id = (select id from corrections where document_id = $1 and corrected_by = $2
                                                     order by created_at desc limit 1)`, [documentId, email]);
    await this.db.query("update reviewer_holds set held_corrections = held_corrections + 1 where user_email = $1 and cleared_at is null", [email]);
  }

  async clearHold(id: string, user: User) {
    const [r] = await this.db.query<{ id: string }>(
      "update reviewer_holds set cleared_by = $2, cleared_at = now() where id = $1 and cleared_at is null returning id", [id, user.email]);
    if (!r) throw new NotFoundException("no such active hold");
    return { cleared: true };
  }

  async list() {
    const items = await this.db.query(
      `select a.document_id, a.source_document_id, f.original_name as name, a.created_by, a.created_at, a.result,
              a.mistakes, a.reviewed_by, a.finished_at, d.status, (select count(*) from jsonb_object_keys(a.answers))::int as answers
       from audit_items a join documents d on d.id = a.document_id join files f on f.id = d.file_id
       order by a.created_at desc limit 100`);
    const holds = await this.db.query(
      "select id, user_email, reason, audit_document_id, held_corrections, created_at, cleared_by, cleared_at from reviewer_holds order by created_at desc limit 100");
    return { items, holds };
  }
}
