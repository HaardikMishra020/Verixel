/**
 * pnpm --filter @verixel/core synth
 * Writes made-up statements to testset/: PDFs to files/ (git-ignored), known answers to
 * known-answers/, and the synthetic layout profile to profiles/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { syntheticPdf } from "./pdf.js";
import { syntheticProfile, syntheticStatement } from "./synthetic.js";

const root = resolve(import.meta.dirname, "../../../..");
const sets = [
  { seed: 1, rows: 6, rowsPerPage: 10 },
  { seed: 2, rows: 25, rowsPerPage: 9 },
  { seed: 3, rows: 60, rowsPerPage: 22 },
];
mkdirSync(join(root, "testset/files"), { recursive: true });
mkdirSync(join(root, "testset/known-answers"), { recursive: true });
mkdirSync(join(root, "profiles"), { recursive: true });
for (const s of sets) {
  const { model, known } = syntheticStatement(s);
  const file = `${known.id}.pdf`;
  writeFileSync(join(root, "testset/files", file), syntheticPdf(model));
  writeFileSync(join(root, "testset/known-answers", `${known.id}.json`), JSON.stringify({ ...known, file }, null, 2) + "\n");
  console.log(`wrote ${file} (${model.pages.length} pages, ${known.rows.length} rows)`);
}
writeFileSync(join(root, "profiles", `${syntheticProfile.id}.json`), JSON.stringify(syntheticProfile, null, 2) + "\n");
console.log(`wrote profiles/${syntheticProfile.id}.json`);
