import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Queue } from "bullmq";

/** The worker's queue (apps/worker/src/main.ts). Each job processes one document. */
@Injectable()
export class PipelineQueue implements OnModuleDestroy {
  private readonly queue = new Queue("pipeline", { connection: { url: process.env.REDIS_URL ?? "redis://localhost:6379" } });

  enqueue(documentId: string, password?: string, profileId?: string) {
    return this.queue.add("process", { documentId, password, profileId }, {
      attempts: 3, backoff: { type: "exponential", delay: 2000 }, removeOnComplete: 1000, removeOnFail: 5000,
    });
  }

  async onModuleDestroy() {
    await this.queue.close();
  }
}
