import { describe, expect, it } from "vitest";
import {
  definitionOf, DEFINITIONS, extractDocument, gstinCheckChar, gstinChecksumOk, gstInvoice, parseGstin, patternOf,
  scoreDocument, syntheticInvoice, syntheticInvoiceProfile, toExtractionOutput, defineDocumentType,
} from "../src/index.js";

describe("the fields pattern and the GST invoice type", () => {
  it("knows each type by name and pattern", () => {
    expect(Object.keys(DEFINITIONS)).toEqual(["bank_statement", "gst_invoice"]);
    expect(definitionOf("gst_invoice").pattern).toBe("fields");
    expect(patternOf("fields").needsTable).toBe(false);
    expect(() => patternOf("clauses")).toThrow(/not built/);
  });

  it("checks a GSTIN's check character", () => {
    const first14 = "27AAPFU0939F1Z";
    const good = first14 + gstinCheckChar(first14);
    expect(parseGstin(` ${good.toLowerCase()} `)).toEqual({ ok: true, value: good });
    expect(gstinChecksumOk(good)).toBe(true);
    // One misread character (8 for B) breaks the check.
    expect(gstinChecksumOk(good.replace("AAPFU", "AAPF8").replace(/^(.{14})./, `$1${good[14]}`))).toBe(false);
    expect(parseGstin("27AAPFU0939F1")).toMatchObject({ ok: false });
  });

  it("finds a header label OCR misread as a digit (Sl as S1)", () => {
    const { model, known } = syntheticInvoice({ seed: 3, items: 4 });
    const p = model.pages[0]!;
    const ocrd = { ...model, pages: [{ ...p, elements: p.elements.map((e) => (e.text === "Sl" ? { ...e, text: "S1" } : e.kind === "line" && e.text.startsWith("Sl ") ? { ...e, text: "S1" + e.text.slice(2) } : e)) }] };
    const run = extractDocument(ocrd, [syntheticInvoiceProfile], gstInvoice);
    if (run.outcome !== "read") throw new Error(run.reason);
    expect(run.doc.rows.length).toBe(known.rows.length);
  });

  it("refuses rules that name unknown columns or fields", () => {
    expect(() => defineDocumentType({ name: "x", version: 1, pattern: "fields", fields: { a: { type: "money" } },
      checks: [{ rule: "r", compiled: { kind: "fields_sum_equals", fields: ["a", "b"], equals: "a" } }] })).toThrow(/unknown field/);
  });

  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`reads synthetic invoice ${seed} with no wrong values, every value proved`, () => {
      const { model, known } = syntheticInvoice({ seed, items: 3 + seed * 2, itemsPerPage: 8 });
      const run = extractDocument(model, [syntheticInvoiceProfile], gstInvoice);
      if (run.outcome !== "read") throw new Error(run.reason);
      const score = scoreDocument(known, toExtractionOutput(known.id, run.doc, run.statuses));
      expect(score.wrong).toBe(0);
      expect(score.rowsFound).toBe(known.rows.length);
      expect(run.summary.check_failed).toBe(0);
      // Amounts, quantities, rates, taxes and GSTINs are proved; text cannot be.
      for (const ref of ["field:total", "field:taxable_value", "field:seller_gstin", "row:0:amount", "row:0:quantity", "row:0:rate"]) {
        expect(run.statuses.get(ref)?.status, ref).toBe("verified");
      }
      expect(run.statuses.get("row:0:description")?.status).toBe("cannot_check");
    });
  }

  it("catches a misread amount and a misread GSTIN", () => {
    const { model } = syntheticInvoice({ seed: 9, items: 5 });
    /** The model with one word's text changed. */
    const edit = (match: (text: string) => boolean, change: (text: string) => string) => {
      const p = model.pages[0]!;
      const target = p.elements.find((e) => e.kind === "word" && match(e.text))!;
      return { ...model, pages: [{ ...p, elements: p.elements.map((e) => (e.id === target.id ? { ...e, text: change(e.text) } : e)) }, ...model.pages.slice(1)] };
    };
    // The first amount on the page (a rate or an amount of the first item) with its last whole digit changed.
    const amount = edit((t) => /^\d[\d,]*\.\d{2}$/.test(t), (t) => t.replace(/(\d)(\.\d{2})$/, (_, d, c) => `${(Number(d) + 3) % 10}${c}`));
    const r1 = extractDocument(amount, [syntheticInvoiceProfile], gstInvoice);
    if (r1.outcome !== "read") throw new Error(r1.outcome);
    expect(r1.summary.check_failed).toBeGreaterThan(0);
    expect(r1.statuses.get("row:0:amount")!.status === "check_failed" || r1.statuses.get("row:0:rate")!.status === "check_failed").toBe(true);

    const gstin = edit((t) => /^\d{2}[A-Z]{5}\d{4}/.test(t), (t) => t.slice(0, 7) + (t[7] === "1" ? "7" : "1") + t.slice(8));
    const r2 = extractDocument(gstin, [syntheticInvoiceProfile], gstInvoice);
    if (r2.outcome !== "read") throw new Error(r2.outcome);
    expect(r2.statuses.get("field:seller_gstin")).toMatchObject({ status: "check_failed", reason: expect.stringContaining("check character") });
  });
});
