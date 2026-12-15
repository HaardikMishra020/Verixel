import { Queue } from "bullmq";
import { aiSetting } from "@verixel/ai";
import { q } from "./db.js";

/**
 * Profile health (build plan 5.5). Every read with a layout profile is recorded as read, before any
 * correction. When too many of the recent documents read with a trusted profile have a failed check,
 * the bank has probably changed its layout: the profile is demoted to candidate, and its documents
 * still in review are read again, so their values wait for a person.
 *
 * Settings: profile_health.window_docs (10 most recent documents since the profile's last state
 * change), profile_health.min_docs (5 before it judges), profile_health.max_failing_share (0.4).
 */

let queue: Queue | null = null;
const pipeline = () => (queue ??= new Queue("pipeline", { connection: { url: process.env.REDIS_URL ?? "redis://localhost:6379" } }));

export interface Health { documents: number; failing: number; share: number }

/** Health over the window: the latest read of each recent document since the profile's last state change. */
export async function profileHealth(profileId: string, windowDocs: number): Promise<Health> {
  const [r] = await q<{ documents: number; failing: number }>(
    `with latest as (
       select distinct on (pr.document_id) pr.document_id, pr.check_failed, pr.created_at
       from profile_reads pr join layout_profiles p on p.id = pr.profile_id
       where pr.profile_id = $1 and pr.created_at >= p.state_changed_at
       order by pr.document_id, pr.created_at desc
     ), recent as (select * from latest order by created_at desc limit $2)
     select count(*)::int as documents, count(*) filter (where check_failed > 0)::int as failing from recent`,
    [profileId, windowDocs]);
  const documents = r?.documents ?? 0;
  const failing = r?.failing ?? 0;
  return { documents, failing, share: documents ? failing / documents : 0 };
}

export async function recordRead(profileId: string, documentId: string, summary: Record<string, number>) {
  const total = Object.values(summary).reduce((a, b) => a + b, 0);
  await q(
    `insert into profile_reads (profile_id, document_id, read_no, values_read, check_failed, needs_look)
     select $1, $2, read_no, $3, $4, $5 from documents where id = $2 and audit_of is null
     on conflict do nothing`,
    [profileId, documentId, total, summary.check_failed ?? 0, summary.needs_look ?? 0]);
}

/** Judge a trusted profile after a read; returns the demotion reason, or null. */
export async function judgeProfile(profileId: string): Promise<string | null> {
  const [p] = await q<{ state: string }>("select state from layout_profiles where id = $1", [profileId]);
  if (p?.state !== "trusted") return null;
  const windowDocs = Number(await aiSetting(q, "profile_health.window_docs", 10));
  const minDocs = Number(await aiSetting(q, "profile_health.min_docs", 5));
  const maxShare = Number(await aiSetting(q, "profile_health.max_failing_share", 0.4));
  const h = await profileHealth(profileId, windowDocs);
  if (h.documents < minDocs || h.share < maxShare) return null;
  const reason = `demoted: ${h.failing} of the last ${h.documents} documents had a failed check; the layout may have changed`;
  const [changed] = await q<{ id: string }>(
    `update layout_profiles set state = 'candidate', state_reason = $2, state_changed_by = 'system', state_changed_at = now(), corrections = 0
     where id = $1 and state = 'trusted' returning id`, [profileId, reason]);
  if (!changed) return null;
  console.log(`profile ${profileId} → candidate: ${reason}`);
  // Its documents in review are read again, now as a candidate layout: their values wait for a person.
  const docs = await q<{ id: string }>("select id from documents where matched_profile_id = $1 and status = 'in_review'", [profileId]);
  for (const d of docs) {
    await pipeline().add("process", { documentId: d.id }, { attempts: 3, backoff: { type: "exponential", delay: 2000 }, removeOnComplete: 1000, removeOnFail: 5000 });
  }
  return reason;
}
