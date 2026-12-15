import type { DocumentTypeDefinition, ValueType } from "../definition.js";
import { allRefs, getValue } from "../document.js";
import { elementIndex, type DocumentModel } from "../model.js";
import { readTyped } from "../types/read.js";
import type { CheckFn, CheckResult } from "./types.js";

/** Spacing and digit grouping are the only differences allowed between a value and its page text. */
const norm = (s: string) => s.replace(/[\s,]/g, "").toLowerCase();
/** Words kept apart, for finding a value inside a cell or paragraph. */
const words = (s: string) => ` ${s.replace(/,/g, "").toLowerCase().split(/\s+/).filter(Boolean).join(" ")} `;

function refType(ref: string, def: DocumentTypeDefinition): ValueType | null {
  const [kind, a, b] = ref.split(":");
  if (kind === "field") return def.fields[a!]?.type ?? null;
  return def.table?.columns[b!]?.type ?? null;
}

/**
 * Every value resolves to element IDs on the page, and the page text at those IDs reads as exactly
 * this value. A value a model typed, or one that drifted from its source, fails here.
 */
export function groundingCheck(model: DocumentModel): CheckFn {
  const index = elementIndex(model);
  return (doc, def) => {
    const results: CheckResult[] = [];
    for (const ref of allRefs(doc)) {
      const v = getValue(doc, ref)!;
      if (!v.grounding.length) continue; // ungrounded values are capped by the status rules
      const id = "grounding.verbatim";
      const els = v.grounding.map((g) => index.get(g));
      if (els.some((e) => !e)) {
        results.push({ checkId: id, outcome: "failed", covers: [ref], proves: false,
          message: "points at elements that are not on the page" });
        continue;
      }
      let pageText = els.map((e) => e!.el.text).join(" ");
      if (v.raw !== undefined && norm(v.raw) !== norm(pageText)) {
        // A cell or Word paragraph can hold the label and the value, or two values ("01/04/2024 to
        // 30/04/2024"): there the value must be a run of whole words inside it.
        const whole = els.every((e) => e!.el.kind !== "word") && words(pageText).includes(words(v.raw));
        if (!whole) {
          results.push({ checkId: id, outcome: "failed", covers: [ref], proves: false,
            message: `page reads "${pageText}", value says "${v.raw}"` });
          continue;
        }
        pageText = v.raw;
      }
      const type = refType(ref, def);
      if (type && v.value !== null && v.value !== undefined) {
        const col = ref.split(":")[2];
        const r = readTyped(type, pageText, { absolute: col === "debit" || col === "credit" });
        if (!r.ok || r.value !== v.value) {
          results.push({ checkId: id, outcome: "failed", covers: [ref], proves: false,
            message: `page text "${pageText}" does not read as this value` });
          continue;
        }
      }
      results.push({ checkId: id, outcome: "passed", covers: [ref], proves: false });
    }
    return results;
  };
}
