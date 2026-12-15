import { pool, q } from "./db.js";
import { deleteObject } from "./storage.js";

/**
 * Upload retention (build plan, "Data on preview"): files older than `retention.upload_days` lose
 * their original and their page text. Kept: the extracted values and review history (exports still
 * work), every test-set file, and any file with a document not finished yet (queued, processing or
 * in review, which includes audit copies of it). A stored original shared by duplicate uploads is
 * deleted only when no file still needs it. 0 or less keeps everything.
 */
export async function purgeOldUploads(now = new Date()): Promise<number> {
  const [s] = await q<{ value: unknown }>("select value from settings where key = 'retention.upload_days' order by version desc limit 1");
  const days = Number(s?.value ?? 30);
  if (!Number.isFinite(days) || days <= 0) return 0;
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  // Claimed in one statement, so two workers never purge the same file twice.
  const purged = await q<{ id: string; storage_key: string }>(
    `update files f set purged_at = now()
     where f.purged_at is null and not f.is_test_set and f.created_at < $1
       and not exists (select 1 from documents d where d.file_id = f.id and d.status not in ('approved', 'declined', 'failed'))
     returning f.id, f.storage_key`, [cutoff]);
  for (const f of purged) {
    await pool.query("delete from pages where file_id = $1", [f.id]); // elements go with their pages
    const [{ n } = { n: 0 }] = await q<{ n: number }>(
      "select count(*)::int as n from files where storage_key = $1 and purged_at is null", [f.storage_key]);
    if (n === 0) await deleteObject(f.storage_key);
  }
  if (purged.length) console.log(`retention: deleted the originals and page text of ${purged.length} upload(s) older than ${days} days`);
  return purged.length;
}

/** Run now, then every six hours. */
export function scheduleRetention() {
  const run = () => purgeOldUploads().catch((e) => console.error(`retention failed: ${(e as Error).message}`));
  void run();
  return setInterval(run, 6 * 3_600_000).unref();
}
