/**
 * Create the first admin (or any user) and print a one-time sign-in link.
 *   pnpm --filter @verixel/api invite <email> "<name>" [admin|reviewer]
 * WEB_URL sets the link's origin (default http://localhost:3000).
 */
import "reflect-metadata";
import { Db } from "./db/db";
import { runMigrations } from "./db/migrate";
import { AuthService } from "./auth/auth.service";

async function main() {
  const [email, name, role = "reviewer"] = process.argv.slice(2);
  if (!email || !name) {
    console.error('usage: invite <email> "<name>" [admin|reviewer]');
    process.exit(2);
  }
  const db = new Db();
  await runMigrations(db);
  const { user, token } = await new AuthService(db).invite(email, name, role === "admin" ? "admin" : "reviewer", null);
  console.log(`${user.role} ${user.email}: ${process.env.WEB_URL ?? "http://localhost:3000"}/invite/${token}`);
  console.log("The link works once and expires in 7 days.");
  await db.pool.end();
}
main();
