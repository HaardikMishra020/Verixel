/**
 * pnpm score [testsetDir]
 * Reads known answers from <dir>/known-answers/*.json and Verixel output from <dir>/outputs/*.json
 * (same file name), then prints the measures. A known answer with no output scores as all missing.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { scoreDocument, scoreSet, type ExtractionOutput, type KnownAnswer } from "./scorer.js";

const dir = resolve(process.argv[2] ?? join(import.meta.dirname, "../../../../testset"));
const knownDir = join(dir, "known-answers");
const outDir = join(dir, "outputs");
const files = existsSync(knownDir) ? readdirSync(knownDir).filter((f) => f.endsWith(".json")) : [];
if (files.length === 0) {
  console.log(`No known answers in ${knownDir}`);
  process.exit(0);
}

const scores = files.map((f) => {
  const known = JSON.parse(readFileSync(join(knownDir, f), "utf8")) as KnownAnswer;
  const outPath = join(outDir, f);
  const out: ExtractionOutput = existsSync(outPath)
    ? JSON.parse(readFileSync(outPath, "utf8"))
    : { id: known.id, fields: {}, rows: [] };
  return scoreDocument(known, out);
});

const pct = (x: number, digits = 2) => `${(x * 100).toFixed(digits)}%`;
const set = scoreSet(scores);
console.log(`Verixel test-set run · ${set.documents} documents · ${dir}\n`);
console.table({
  "Field accuracy": pct(set.fieldAccuracy),
  "Row recall": pct(set.rowRecall),
  "Silent error rate": `${(set.silentErrorRate * 10000).toFixed(2)} per 10,000 values`,
  "Caught error share": pct(set.caughtErrorShare),
});
console.log("By issuer");
console.table(Object.fromEntries(Object.entries(set.byIssuer).map(([k, v]) => [k, { docs: v.documents, accuracy: pct(v.fieldAccuracy) }])));
console.log("By file kind");
console.table(Object.fromEntries(Object.entries(set.byFileKind).map(([k, v]) => [k, { docs: v.documents, accuracy: pct(v.fieldAccuracy) }])));
console.log("Per document");
console.table(scores.map((s) => ({ id: s.id, values: s.values, wrong: s.wrong, silent: s.silentErrors, rows: `${s.rowsFound}/${s.rowsExpected}`, extra: s.extraRows })));
