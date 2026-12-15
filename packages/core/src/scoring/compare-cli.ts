/**
 * pnpm compare A B [testsetDir]
 * Two runs of the test set side by side (6.4: hosted against own servers, one OCR engine against
 * another). A run is a name given to `testset:run --run NAME`; "default" is the plain outputs/.
 * The measures that decide: silent errors first (a wrong value marked Verified), then accuracy.
 */
import { join, resolve } from "node:path";
import { scoreRun } from "./run.js";
import { scoreSet, type DocumentScore } from "./scorer.js";

const [a, b, d] = process.argv.slice(2);
if (!a || !b) {
  console.log("usage: pnpm compare A B [testsetDir]   (run names from testset:run --run NAME; default = outputs/)");
  process.exit(1);
}
const dir = resolve(d ?? join(import.meta.dirname, "../../../../testset"));
const runOf = (name: string) => scoreRun(dir, name === "default" ? undefined : name);
const [sa, sb] = [runOf(a), runOf(b)];
const [A, B] = [scoreSet(sa), scoreSet(sb)];
const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
const per10k = (x: number) => `${(x * 10000).toFixed(2)}`;
console.log(`Test set ${dir} · ${A.documents} documents\n`);
console.table({
  "Field accuracy": { [a]: pct(A.fieldAccuracy), [b]: pct(B.fieldAccuracy) },
  "Row recall": { [a]: pct(A.rowRecall), [b]: pct(B.rowRecall) },
  "Silent errors per 10,000": { [a]: per10k(A.silentErrorRate), [b]: per10k(B.silentErrorRate) },
  "Caught error share": { [a]: pct(A.caughtErrorShare), [b]: pct(B.caughtErrorShare) },
});
const byId = (s: DocumentScore[]) => new Map(s.map((x) => [x.id, x]));
const ma = byId(sa), mb = byId(sb);
const differ = [...ma.keys()].filter((id) => ma.get(id)!.wrong !== mb.get(id)?.wrong || ma.get(id)!.silentErrors !== mb.get(id)?.silentErrors);
if (differ.length) {
  console.log("Documents that differ");
  console.table(differ.map((id) => ({
    id, [`${a} wrong`]: ma.get(id)!.wrong, [`${b} wrong`]: mb.get(id)?.wrong, [`${a} silent`]: ma.get(id)!.silentErrors, [`${b} silent`]: mb.get(id)?.silentErrors,
  })));
} else console.log("Every document scores the same in both runs.");
const better = B.silentErrorRate !== A.silentErrorRate ? (B.silentErrorRate < A.silentErrorRate ? b : a)
  : B.fieldAccuracy !== A.fieldAccuracy ? (B.fieldAccuracy > A.fieldAccuracy ? b : a) : null;
console.log(better ? `\nBetter on this test set: ${better} (fewer silent errors first, then accuracy).` : "\nNo difference on this test set.");
