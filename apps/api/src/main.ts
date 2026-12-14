import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { runMigrations } from "./db/migrate";
import { Db } from "./db/db";

async function bootstrap() {
  await runMigrations(new Db());
  const app = await NestFactory.create(AppModule);
  app.enableCors({ origin: process.env.WEB_ORIGIN?.split(",") ?? true });
  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);
  console.log(`Verixel API on :${port}`);
}
bootstrap();
