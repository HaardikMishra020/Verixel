/**
 * pnpm testset:run [testsetDir]
 * Reads every known-answer document (any type) whose file is in testset/files through the real pipeline
 * (parser service → profile match → code read → checks) and writes testset/outputs/<id>.json.
 * Then run `pnpm score`. Needs the parser service at PARSER_URL.
 *
 * Comparing set-ups (6.4): `--run NAME` writes to outputs-NAME/ instead; `--ocr ENGINE` picks the OCR
 * engine (rapidocr, paddleocr); `--as-picture` reads every PDF as if scanned, so OCR reads it all.
 * Then `pnpm score --run NAME`, or `pnpm compare A B` for two runs side by side.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { extractDocument, toExtractionOutput, type KnownAnswer } from "@verixel/core";
import { fetchDocumentModel } from "./parser.js";
import { loadProfileFiles } from "./profiles.js";

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const run = flag("--run");
const ocrEngine = flag("--ocr");
const only = flag("--only")?.split(","); // rerun these known-answer IDs only, keeping the run's other outputs
const asPicture = args.includes("--as-picture") && !!args.splice(args.indexOf("--as-picture"), 1);
const dir = resolve(args[0] ?? join(import.meta.dirname, "../../../testset"));
const outputs = run ? `outputs-${run}` : "outputs";
const profiles = loadProfileFiles();
mkdirSync(join(dir, outputs), { recursive: true });
console.log(`test set → ${outputs}/${ocrEngine ? ` · OCR ${ocrEngine}` : ""}${asPicture ? " · read as pictures" : ""}`);

for (const f of readdirSync(join(dir, "known-answers")).filter((f) => f.endsWith(".json"))) {
  const known = JSON.parse(readFileSync(join(dir, "known-answers", f), "utf8")) as KnownAnswer;
  if (only && !only.includes(known.id)) continue;
  const path = join(dir, "files", known.file);
  if (!existsSync(path)) { console.log(`${known.id}: file ${known.file} not present, skipped`); continue; }
  const started = Date.now();
  const model = await fetchDocumentModel(readFileSync(path), known.file, undefined, { ocrEngine, asPicture });
  const read = extractDocument(model, profiles, "any");
  if (read.outcome !== "read") {
    console.log(`${known.id}: ${read.outcome} (${read.reason})`);
    writeFileSync(join(dir, outputs, f), JSON.stringify({ id: known.id, fields: {}, rows: [] }, null, 2));
    continue;
  }
  writeFileSync(join(dir, outputs, f), JSON.stringify(toExtractionOutput(known.id, read.doc, read.statuses), null, 2) + "\n");
  const s = read.summary;
  console.log(`${known.id}: ${read.profile.id} · ${read.doc.rows.length} rows · verified ${s.verified}, needs a look ${s.needs_look}, ` +
    `failed ${s.check_failed}, cannot check ${s.cannot_check} · ${Date.now() - started} ms`);
  for (const n of read.notes) console.log(`  note: ${n}`);
}
