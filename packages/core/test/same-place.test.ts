import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { extractDocument, syntheticInvoiceProfile, type DocumentModel } from "../src/index.js";

/**
 * The seller's GSTIN is the first "GSTIN" on an invoice and the buyer's the last. When OCR misses the
 * seller's label, both are the buyer's: a valid GSTIN in the wrong field, which once came out
 * Verified (PaddleOCR on invoice 6). Two fields from one place on the page must never be verified.
 */
describe("fields read from the same place", () => {
  const model = JSON.parse(readFileSync(join(import.meta.dirname, "../../../services/parser/tests/golden/invoice.model.json"), "utf8")) as DocumentModel;

  it("reads the two GSTINs apart when both labels are there", () => {
    const run = extractDocument(model, [syntheticInvoiceProfile], "any");
    if (run.outcome !== "read") throw new Error(run.reason);
    expect(run.doc.fields.seller_gstin!.value).not.toBe(run.doc.fields.buyer_gstin!.value);
    expect(run.statuses.get("field:seller_gstin")!.status).toBe("verified");
  });

  it("flags both, and verifies neither, when the seller's label is unreadable", () => {
    const blurred = structuredClone(model);
    const first = blurred.pages[0]!.elements.filter((e) => e.text.startsWith("GSTIN"));
    for (const e of first.slice(0, 2)) e.text = e.text.replace("GSTIN", "G5T1W"); // the seller's word and line
    const run = extractDocument(blurred, [syntheticInvoiceProfile], "any");
    if (run.outcome !== "read") throw new Error(run.reason);
    expect(run.doc.fields.seller_gstin!.value).toBe(run.doc.fields.buyer_gstin!.value);
    for (const ref of ["field:seller_gstin", "field:buyer_gstin"]) {
      expect(run.statuses.get(ref)).toMatchObject({ status: "needs_look", reason: expect.stringContaining("same place") });
    }
  });
});
