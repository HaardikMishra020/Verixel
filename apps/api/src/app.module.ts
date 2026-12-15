import { Controller, Get, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthController } from "./auth/auth.controller";
import { AuthGuard, Public } from "./auth/auth.guard";
import { AuthService } from "./auth/auth.service";
import { Db } from "./db/db";
import { FilesController } from "./files/files.controller";
import { FilesService } from "./files/files.service";
import { Storage } from "./storage/storage";
import { DocumentsController } from "./documents/documents.controller";
import { DocumentsService } from "./documents/documents.service";
import { LayoutService } from "./documents/layout.service";
import { ProblemsController } from "./documents/problems.controller";
import { LearningController } from "./learning/learning.controller";
import { LearningService } from "./learning/learning.service";
import { RulesService } from "./learning/rules.service";
import { AuditService } from "./learning/audit.service";
import { PipelineQueue } from "./queue/pipeline-queue";

@Controller()
class HealthController {
  constructor(private readonly db: Db) {}

  @Public()
  @Get("health")
  async health() {
    await this.db.query("select 1");
    return { ok: true };
  }
}

@Module({
  controllers: [HealthController, AuthController, FilesController, DocumentsController, ProblemsController, LearningController],
  providers: [Db, Storage, PipelineQueue, FilesService, DocumentsService, LayoutService, LearningService, RulesService, AuditService, AuthService, { provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
