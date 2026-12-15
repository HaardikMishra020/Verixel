import { describe, expect, it } from "vitest";
import { bankStatement, extractDocument, syntheticProfile, syntheticStatement, type DocumentModel } from "../src/index.js";

const typed = (model: DocumentModel): DocumentModel => ({
  ...model, pages: model.pages.map((p) => ({ ...p, page_type: "statement" as const })),
});

describe("page identification and the quality gate in extraction", () => {
  const { model } = syntheticStatement({ rows: 20, rowsPerPage: 8, seed: 21 });

  it("does not read a terms page, and says so", () => {
    const m = typed(model);
    const terms = { number: 99, text_layer: "trusted" as const, page_type: "terms" as const, page_type_reason: "notices",
      elements: [{ id: "p99-l001", kind: "line" as const, text: "01/04/2024 Interest 1.00 99,999.00", source: "text_layer" }] };
    const run = extractDocument({ ...m, pages: [...m.pages, terms] }, [syntheticProfile], bankStatement);
    expect(run.outcome).toBe("read");
    if (run.outcome !== "read") return;
    expect(run.doc.rows).toHaveLength(20);
    expect(run.notes.some((n) => n.startsWith("page 99: terms"))).toBe(true);
  });

  it("declines a document with no statement page and no layout that fits", () => {
    const m = typed(model);
    const cover: DocumentModel = { ...m, pages: m.pages.map((p) => ({ ...p, page_type: "cover" as const })) };
    const run = extractDocument(cover, [], bankStatement);
    expect(run).toMatchObject({ outcome: "declined" });
    expect((run as { reason: string }).reason).toMatch(/does not look like a bank statement/);
    // With statement pages it is a new layout instead.
    expect(extractDocument(m, [], bankStatement).outcome).toBe("new_layout");
  });

  it("asks for a better copy when a picture page is too poor, and says OCR is missing otherwise", () => {
    const pic = (too_poor: boolean): DocumentModel => ({
      kind: "image", sha256: "", pages: [{ number: 1, text_layer: "none", page_type: "unknown", elements: [],
        quality: { blank: false, issues: too_poor ? ["blurred (sharpness 4.0, needs 12.0)"] : [], too_poor, score: too_poor ? 0.3 : 1 } }],
    });
    const poor = extractDocument(pic(true), [syntheticProfile], bankStatement) as { outcome: string; reason: string };
    expect(poor.outcome).toBe("declined");
    expect(poor.reason).toMatch(/better copy.*blurred/);
    expect((extractDocument(pic(false), [syntheticProfile], bankStatement) as { reason: string }).reason).toMatch(/OCR could not read/);
  });

  it("reads OCR pages, but one OCR reading never verifies a value", () => {
    const ocr: DocumentModel = { ...model, kind: "pdf", pages: model.pages.map((p) => ({ ...p, text_layer: "ocr" as const })) };
    const run = extractDocument(ocr, [syntheticProfile], bankStatement);
    expect(run.outcome).toBe("read");
    if (run.outcome !== "read") return;
    expect(run.summary.verified).toBe(0);
    expect(run.summary.check_failed).toBe(0);
    expect([...run.statuses.values()].some((s) => s.reason.includes("OCR once"))).toBe(true);
  });

  it("reads old models with no page types as before", () => {
    expect(extractDocument(model, [syntheticProfile], bankStatement).outcome).toBe("read");
  });
});
