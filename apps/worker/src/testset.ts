/**
 * pnpm testset:run [testsetDir]
 * Reads every known-answer statement whose file is in testset/files through the real pipeline
 * (parser service → profile match → code read → checks) and writes testset/outputs/<id>.json.
 * Then run `pnpm score`. Needs the parser service at PARSER_URL.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { extractDocument, toExtractionOutput, type KnownAnswer } from "@verixel/core";
import { fetchDocumentModel } from "./parser.js";
import { loadProfileFiles } from "./profiles.js";

const dir = resolve(process.argv[2] ?? join(import.meta.dirname, "../../../testset"));
const profiles = loadProfileFiles();
mkdirSync(join(dir, "outputs"), { recursive: true });

for (const f of readdirSync(join(dir, "known-answers")).filter((f) => f.endsWith(".json"))) {
  const known = JSON.parse(readFileSync(join(dir, "known-answers", f), "utf8")) as KnownAnswer;
  const path = join(dir, "files", known.file);
  if (!existsSync(path)) { console.log(`${known.id}: file ${known.file} not present, skipped`); continue; }
  const started = Date.now();
  const model = await fetchDocumentModel(readFileSync(path), known.file);
  const run = extractDocument(model, profiles);
  if (run.outcome !== "read") {
    console.log(`${known.id}: ${run.outcome} (${run.reason})`);
    writeFileSync(join(dir, "outputs", f), JSON.stringify({ id: known.id, fields: {}, rows: [] }, null, 2));
    continue;
  }
  writeFileSync(join(dir, "outputs", f), JSON.stringify(toExtractionOutput(known.id, run.doc, run.statuses), null, 2) + "\n");
  const s = run.summary;
  console.log(`${known.id}: ${run.profile.id} · ${run.doc.rows.length} rows · verified ${s.verified}, needs a look ${s.needs_look}, ` +
    `failed ${s.check_failed}, cannot check ${s.cannot_check} · ${Date.now() - started} ms`);
  for (const n of run.notes) console.log(`  note: ${n}`);
}
