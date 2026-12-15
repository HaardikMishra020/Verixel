/**
 * pnpm --filter @verixel/core synth
 * Writes made-up statements and GST invoices to testset/: PDFs to files/ (git-ignored), known answers to
 * known-answers/, and the synthetic layout profile to profiles/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { syntheticPdf } from "./pdf.js";
import { syntheticProfile, syntheticStatement } from "./synthetic.js";
import { syntheticInvoice, syntheticInvoiceProfile } from "./synthetic-invoice.js";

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
// 20 GST invoices (6.2): 2 to 21 items, the longer ones over two pages; intra- and inter-state.
for (let seed = 1; seed <= 20; seed++) {
  const { model, known } = syntheticInvoice({ seed, items: 1 + seed, itemsPerPage: 14 });
  const file = `${known.id}.pdf`;
  writeFileSync(join(root, "testset/files", file), syntheticPdf(model));
  writeFileSync(join(root, "testset/known-answers", `${known.id}.json`), JSON.stringify({ ...known, file }, null, 2) + "\n");
}
console.log("wrote 20 synthetic GST invoices");
for (const p of [syntheticProfile, syntheticInvoiceProfile]) {
  writeFileSync(join(root, "profiles", `${p.id}.json`), JSON.stringify(p, null, 2) + "\n");
  console.log(`wrote profiles/${p.id}.json`);
}
