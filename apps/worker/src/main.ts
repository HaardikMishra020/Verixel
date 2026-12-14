import { Queue, Worker } from "bullmq";
import { STEPS, type PipelineJob, type Step, type StepHandler } from "./pipeline.js";

const connection = { url: process.env.REDIS_URL ?? "redis://localhost:6379" };
export const QUEUE = "pipeline";

/** Steps are filled in phase by phase (docs/PHASES.md). Unbuilt steps stop the job visibly. */
const handlers: Partial<Record<Step, StepHandler>> = {
  intake: async () => ({ next: "identify" }),
};

const queue = new Queue<PipelineJob & { step: Step }>(QUEUE, { connection });

const worker = new Worker<PipelineJob & { step: Step }>(
  QUEUE,
  async (job) => {
    const handler = handlers[job.data.step];
    if (!handler) return { stopped: job.data.step, reason: "step not built yet" };
    const r = await handler(job.data);
    if (r.next !== "done" && r.next !== "stop") {
      await queue.add(r.next, { ...job.data, step: r.next }, { attempts: 3, backoff: { type: "exponential", delay: 2000 } });
    }
    return r;
  },
  { connection, concurrency: Number(process.env.WORKER_CONCURRENCY ?? 4) },
);

worker.on("failed", (job, err) => console.error(`step ${job?.data.step} failed for file ${job?.data.fileId}: ${err.message}`));
console.log(`Verixel worker listening on queue "${QUEUE}" · steps: ${STEPS.join(" → ")}`);

const shutdown = async () => { await worker.close(); await queue.close(); process.exit(0); };
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
