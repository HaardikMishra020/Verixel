import { Controller, Get, Module } from "@nestjs/common";
import { Db } from "./db/db";
import { FilesController } from "./files/files.controller";
import { FilesService } from "./files/files.service";
import { Storage } from "./storage/storage";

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
  controllers: [HealthController, FilesController],
  providers: [Db, Storage, FilesService],
})
export class AppModule {}
