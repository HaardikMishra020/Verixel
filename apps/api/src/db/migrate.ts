import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Db } from "./db";

/** Applies db/migrations/*.sql in name order, once each, inside a transaction. */
export async function runMigrations(db: Db) {
  const dir = [process.env.MIGRATIONS_DIR, resolve(__dirname, "../../../../db/migrations"), "/app/db/migrations"]
    .filter((d): d is string => !!d)
    .find((d) => existsSync(d));
  if (!dir) throw new Error("migrations folder not found");
  await db.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await db.query<{ name: string }>("select name from schema_migrations")).map((r) => r.name));
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(name)) continue;
    const client = await db.pool.connect();
    try {
      await client.query("begin");
      await client.query(readFileSync(join(dir, name), "utf8"));
      await client.query("insert into schema_migrations (name) values ($1)", [name]);
      await client.query("commit");
      console.log(`migration applied: ${name}`);
    } catch (e) {
      await client.query("rollback");
      throw e;
    } finally {
      client.release();
    }
  }
}
