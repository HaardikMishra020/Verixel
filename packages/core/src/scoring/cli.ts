/**
 * pnpm score [testsetDir] [--run NAME]
 * Reads known answers from <dir>/known-answers/*.json and Verixel output from <dir>/outputs/*.json
 * (same file name), then prints the measures. A known answer with no output scores as all missing.
 */
import { join, resolve } from "node:path";
import { scoreRun } from "./run.js";
import { scoreSet } from "./scorer.js";

const args = process.argv.slice(2);
const runAt = args.indexOf("--run");
const run = runAt >= 0 ? args.splice(runAt, 2)[1] : undefined;
const dir = resolve(args[0] ?? join(import.meta.dirname, "../../../../testset"));
const scores = scoreRun(dir, run);
if (scores.length === 0) {
  console.log(`No known answers in ${join(dir, "known-answers")}`);
  process.exit(0);
}

const pct = (x: number, digits = 2) => `${(x * 100).toFixed(digits)}%`;
const set = scoreSet(scores);
console.log(`Verixel test-set run${run ? ` "${run}"` : ""} · ${set.documents} documents · ${dir}\n`);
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
