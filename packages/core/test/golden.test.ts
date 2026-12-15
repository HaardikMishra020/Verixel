import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { extractDocument, syntheticInvoiceProfile, syntheticProfile, toExtractionOutput, type DocumentModel } from "../src/index.js";

/**
 * Golden tests (build plan, "Testing"): extraction from the parser's saved document models of two
 * fixed sample files (services/parser/tests/golden) is compared with saved output: the profile and
 * type chosen, every value with its status, and every check's outcome. A change to reading or
 * checking that moves any of these is seen on the next push.
 *
 * After a deliberate change: pnpm --filter @verixel/core exec vitest run test/golden.test.ts -u
 */
const parserGolden = join(import.meta.dirname, "../../../services/parser/tests/golden");

describe("golden extraction", () => {
  for (const name of ["statement", "invoice", "statement.xlsx", "statement.docx", "statement.xls"]) {
    it(`${name}: same values, statuses and check outcomes as saved`, async () => {
      const model = JSON.parse(readFileSync(join(parserGolden, `${name}.model.json`), "utf8")) as DocumentModel;
      const run = extractDocument(model, [syntheticProfile, syntheticInvoiceProfile], "any");
      if (run.outcome !== "read") throw new Error(`${run.outcome}: ${run.reason}`);
      const out = toExtractionOutput(name, run.doc, run.statuses);
      const golden = {
        profile: run.profile.id,
        documentType: run.doc.documentType,
        summary: run.summary,
        fields: out.fields,
        rows: out.rows,
        checks: run.results
          .map((r) => `${r.checkId} ${r.outcome}${r.location?.row !== undefined ? ` row ${r.location.row}` : ""}${r.location?.field ? ` ${r.location.field}` : ""}`)
          .sort(),
        notes: run.notes,
      };
      await expect(JSON.stringify(golden, null, 1) + "\n").toMatchFileSnapshot(`golden/${name}.extraction.json`);
    });
  }
});
