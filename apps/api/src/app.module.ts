import { Controller, Get, Module } from "@nestjs/common";
import { Db } from "./db/db";
import { FilesController } from "./files/files.controller";
import { FilesService } from "./files/files.service";
import { Storage } from "./storage/storage";
import { DocumentsController } from "./documents/documents.controller";
import { PipelineQueue } from "./queue/pipeline-queue";

@Controller()
class HealthController {
  constructor(private readonly db: Db) {}

  @Get("health")
  async health() {
    await this.db.query("select 1");
    return { ok: true };
  }
}

@Module({
  controllers: [HealthController, FilesController, DocumentsController],
  providers: [Db, Storage, PipelineQueue, FilesService],
})
export class AppModule {}
