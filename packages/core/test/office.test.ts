import { describe, expect, it } from "vitest";
import { bankStatement, DEFAULT_CHECK_SETTINGS, type DocumentModel, type ExtractedDocument } from "../src/index.js";
import { groundingCheck } from "../src/checks/grounding.js";

/** Sheets and Word: a value may be whole words inside one cell or paragraph, and nothing looser. */
describe("grounding inside a cell or paragraph", () => {
  const model: DocumentModel = {
    kind: "xlsx", sha256: "x", pages: [{ number: 1, text_layer: "trusted", elements: [
      { id: "s1-r3-c2", kind: "cell", text: "01/04/2024 to 30/04/2024", row: 3, col: 2, source: "sheet" },
      { id: "d1-l002", kind: "line", text: "Account No: 000012345678", source: "docx" },
      { id: "p1-w0001", kind: "word", text: "01/04/2024to", source: "text_layer" },
    ] }],
  };
  const doc = (fields: ExtractedDocument["fields"]): ExtractedDocument =>
    ({ documentType: "bank_statement", version: 1, fields, rows: [], profileState: "trusted" });
  const run = (fields: ExtractedDocument["fields"]) =>
    groundingCheck(model)(doc(fields), bankStatement, DEFAULT_CHECK_SETTINGS).map((r) => [r.covers[0], r.outcome]);

  it("passes a value that is whole words of its cell or paragraph", () => {
    expect(run({
      period_from: { raw: "01/04/2024", value: "2024-04-01", grounding: ["s1-r3-c2"] },
      period_to: { raw: "30/04/2024", value: "2024-04-30", grounding: ["s1-r3-c2"] },
      account_number: { raw: "000012345678", value: "000012345678", grounding: ["d1-l002"] },
    })).toEqual([["field:period_from", "passed"], ["field:period_to", "passed"], ["field:account_number", "passed"]]);
  });

  it("fails a value that is not there, part of a word, or inside a PDF word", () => {
    expect(run({
      period_from: { raw: "02/04/2024", value: "2024-04-02", grounding: ["s1-r3-c2"] },
      account_number: { raw: "00001234567", value: "00001234567", grounding: ["d1-l002"] },
      period_to: { raw: "01/04/2024", value: "2024-04-01", grounding: ["p1-w0001"] },
    }).map((r) => r[1])).toEqual(["failed", "failed", "failed"]);
  });
});
