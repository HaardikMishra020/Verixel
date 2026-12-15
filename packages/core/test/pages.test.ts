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

  const ocrWith = (second: (text: string, id: string) => string | undefined): DocumentModel => ({
    ...model, kind: "pdf",
    pages: model.pages.map((p) => ({
      ...p, text_layer: "ocr" as const,
      elements: p.elements.map((e) => (e.kind === "word" ? { ...e, second_text: second(e.text, e.id) } : e)),
    })),
  });

  it("verifies OCR values when a second, independent reading agrees", () => {
    const run = extractDocument(ocrWith((t) => t), [syntheticProfile], bankStatement);
    expect(run.outcome).toBe("read");
    if (run.outcome !== "read") return;
    expect(run.summary.verified).toBeGreaterThan(0);
    expect(run.summary.check_failed).toBe(0);
    expect(run.notes.some((n) => /second reading: \d+ value\(s\) agree, 0 differ, \d+ read once/.test(n))).toBe(true);
  });

  it("shows both readings when they disagree, and the value is not verified", () => {
    const { model: clean } = syntheticStatement({ rows: 20, rowsPerPage: 8, seed: 21 });
    const first = extractDocument(clean, [syntheticProfile], bankStatement);
    if (first.outcome !== "read") throw new Error("clean read failed");
    const target = first.doc.rows[3]!.balance!;
    const wordId = target.grounding.find((g) => g.includes("-w"))!;
    const run = extractDocument(ocrWith((t, id) => (id === wordId ? t.replace(/\d/, (d) => (d === "8" ? "3" : "8")) : t)), [syntheticProfile], bankStatement);
    if (run.outcome !== "read") throw new Error("ocr read failed");
    const s = run.statuses.get("row:3:balance")!;
    expect(s.status).toBe("needs_look");
    expect(s.reason).toMatch(new RegExp(`^two readings disagree: ${target.raw!.replace(/[.,]/g, "\\$&")} and `));
    expect(run.doc.rows[3]!.balance!.second).toBeDefined();
  });

  it("a value with any word read only once stays at Needs a look", () => {
    const run = extractDocument(ocrWith((t, id) => (id.endsWith("1") ? undefined : t)), [syntheticProfile], bankStatement);
    if (run.outcome !== "read") throw new Error("ocr read failed");
    const reasons = [...run.statuses.values()].map((s) => s.reason);
    expect(reasons.some((r) => r.includes("OCR once"))).toBe(true);
  });

  it("reads old models with no page types as before", () => {
    expect(extractDocument(model, [syntheticProfile], bankStatement).outcome).toBe("read");
  });
});
