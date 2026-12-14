import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { runMigrations } from "./db/migrate";
import { Db } from "./db/db";

async function bootstrap() {
  await runMigrations(new Db());
  const app = await NestFactory.create(AppModule);
  // The web app reaches the API through its own /api proxy (and Caddy on preview), so the session
  // cookie is first-party. CORS is only for direct calls during development.
  app.enableCors({ origin: process.env.WEB_ORIGIN?.split(",") ?? ["http://localhost:3000"], credentials: true });
  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);
  console.log(`Verixel API on :${port}`);
}
bootstrap();
