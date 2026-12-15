/**
 * End-to-end smoke test for text files: starts the API and worker (built/tsx), uploads a synthetic
 * statement, waits for the pipeline, and checks the stored result. Needs Postgres, Redis and the
 * S3 store (docker compose up -d postgres redis s3) and the parser service on PARSER_URL.
 * Always stops the processes it started.
 *
 *   node scripts/e2e-smoke.mjs [file.pdf]
 */
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const file = process.argv[2] ?? join(root, "testset/files/synthetic-2-25.pdf");
const port = 4100;
const env = {
  ...process.env,
  DATABASE_URL: process.env.DATABASE_URL ?? "postgres://verixel:verixel@localhost:5432/verixel",
  REDIS_URL: process.env.REDIS_URL ?? "redis://localhost:6379",
  S3_ENDPOINT: process.env.S3_ENDPOINT ?? "http://localhost:8333",
  S3_ACCESS_KEY: process.env.S3_ACCESS_KEY ?? "verixel",
  S3_SECRET_KEY: process.env.S3_SECRET_KEY ?? "verixel",
  PARSER_URL: process.env.PARSER_URL ?? "http://localhost:8000",
  PORT: String(port),
};

const children = [];
const start = (name, cmd, args, cwd) => {
  // node runs without a shell, so its PID is the process itself and stopping it leaves nothing behind.
  const c = spawn(cmd, args, { cwd, env, shell: process.platform === "win32" && cmd !== "node" });
  let log = "";
  const keep = (d) => { log = (log + d).slice(-4000); };
  c.stdout.on("data", keep); c.stderr.on("data", keep);
  children.push({ name, c, log: () => log });
  return c;
};
const stopAll = () => {
  for (const { c } of children) {
    // Wait for taskkill: the script exits right after, which would cut a pending kill short.
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(c.pid), "/T", "/F"], { stdio: "ignore" });
    else c.kill("SIGTERM");
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let cookie = "";
const api = (path, init = {}) =>
  fetch(`http://localhost:${port}${path}`, { ...init, headers: { ...(init.headers ?? {}), cookie } });

async function waitFor(fn, ms, what) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const v = await fn(); if (v) return v; } catch {}
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
}

let failed = false;
try {
  start("api", "node", ["dist/main.js"], join(root, "apps/api"));
  await waitFor(async () => (await api("/health")).ok, 30_000, "the API");
  // Sign in as a smoke-test reviewer through a one-time invite, like a tester would.
  const invite = await new Promise((resolve, reject) => {
    const c = spawn("node", ["dist/invite-cli.js", "smoke@verixel.test", "Smoke Test", "reviewer"],
      { cwd: join(root, "apps/api"), env, shell: process.platform === "win32" });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.on("exit", (code) => (code === 0 ? resolve(out.match(/invite\/([\w-]+)/)?.[1]) : reject(new Error("invite failed"))));
  });
  const redeem = await api("/auth/redeem", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: invite }) });
  cookie = (redeem.headers.get("set-cookie") ?? "").split(";")[0];
  if (!redeem.ok || !cookie) throw new Error(`sign-in failed: ${redeem.status}`);
  if ((await fetch(`http://localhost:${port}/documents`)).status !== 401) throw new Error("API answered without a session");
  console.log("signed in with an invite; a request without a session is refused");
  // One node process (tsx as a loader), not npx → shell → tsx → node, whose tree a kill can lose.
  start("worker", "node", ["--import", "tsx", "src/main.ts"], join(root, "apps/worker"));
  await sleep(4000);

  const form = new FormData();
  form.append("file", new Blob([readFileSync(file)]), file.split(/[\\/]/).pop());
  const up = await (await api("/files", { method: "POST", body: form })).json();
  console.log(`uploaded ${up.original_name} → document ${up.document_id}`);

  const d = await waitFor(async () => {
    const r = await (await api(`/documents/${up.document_id}`)).json();
    return ["in_review", "declined", "failed", "approved"].includes(r.document.status) ? r : null;
  }, 60_000, "the pipeline");

  const doc = d.document;
  console.log(`status ${doc.status} · profile ${doc.profile} · ${d.rows.length} rows · summary ${JSON.stringify(doc.summary)}`);
  console.log(`steps ${doc.steps.map((s) => `${s.step} ${s.ms}ms`).join(", ")}`);
  const checks = [
    ["status is in_review", doc.status === "in_review"],
    ["a profile matched", !!doc.profile],
    ["rows were read", d.rows.length > 0],
    ["no check failed", doc.summary?.check_failed === 0],
    ["balances verified", d.rows.length > 0 && d.rows.every((r) => r.balance?.status === "verified")],
    ["values are grounded", d.rows.length > 0 && d.rows.every((r) => r.balance?.grounding?.length > 0)],
  ];
  for (const [name, ok] of checks) { console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) failed = true; }
} catch (e) {
  failed = true;
  console.error(`FAIL ${e.message}`);
  for (const { name, log } of children) console.error(`--- ${name} (last output) ---\n${log()}`);
} finally {
  stopAll();
  await sleep(1000);
  process.exit(failed ? 1 : 0);
}
