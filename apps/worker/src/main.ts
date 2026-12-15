import { Worker } from "bullmq";
import { maskForLog } from "@verixel/core";
import { pool } from "./db.js";
import { STEPS } from "./pipeline.js";
import { processDocument, type ProcessJob } from "./process.js";
import { syncDefinitionsAndProfiles } from "./sync.js";
import { scheduleRetention } from "./retention.js";

export const QUEUE = "pipeline";
const connection = { url: process.env.REDIS_URL ?? "redis://localhost:6379" };

const synced = await syncDefinitionsAndProfiles();
console.log(`synced definitions and ${synced} hand-written profile(s)`);

const worker = new Worker<ProcessJob>(
  QUEUE,
  async (job) => {
    try {
      await processDocument(job.data);
    } catch (e) {
      // Last attempt: mark the document failed so it never sits in "processing".
      if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
        await pool.query("update documents set status = 'failed', decline_reason = $2, updated_at = now() where id = $1",
          [job.data.documentId, String((e as Error).message).slice(0, 500)]);
      }
      throw e;
    }
  },
  { connection, concurrency: Number(process.env.WORKER_CONCURRENCY ?? 4) },
);

let lastError = 0;
worker.on("error", (err) => {
  // Connection errors repeat many times a second; log at most one every 10 seconds.
  if (Date.now() - lastError > 10_000) { lastError = Date.now(); console.error(maskForLog(`worker error: ${err.message}`)); }
});
worker.on("completed", (job) => console.log(`document ${job.data.documentId} processed`));
worker.on("failed", (job, err) => console.error(maskForLog(`document ${job?.data.documentId} failed: ${err.message}`)));
console.log(`Verixel worker on queue "${QUEUE}" · pipeline: ${STEPS.join(" → ")}`);
const retention = scheduleRetention();

const shutdown = async () => { clearInterval(retention); await worker.close(); await pool.end(); process.exit(0); };
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
