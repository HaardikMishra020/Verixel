import { parseAccountNumber, parseIfsc, parsePan } from "../types/formats.js";
import { cellRef, fieldRef } from "../document.js";
import type { StructuredRule } from "../definition.js";
import type { CheckFn, CheckResult } from "./types.js";

/** Checks every definition gets: required fields present, identifier formats valid. */

export const requiredFields: CheckFn = (doc, def) =>
  Object.entries(def.fields)
    .filter(([, f]) => f.required)
    .map(([name]): CheckResult => {
      const v = doc.fields[name]?.value;
      const present = v !== null && v !== undefined && v !== "";
      return present
        ? { checkId: "fields.required", outcome: "passed", covers: [fieldRef(name)], proves: false }
        : { checkId: "fields.required", outcome: "failed", covers: [fieldRef(name)], proves: false,
            location: { field: name }, message: `required field ${name} is missing` };
    });

const FORMAT_PARSERS = { ifsc: parseIfsc, pan: parsePan, account_number: parseAccountNumber } as const;

export const fieldFormats: CheckFn = (doc, def) => {
  const results: CheckResult[] = [];
  for (const [name, f] of Object.entries(def.fields)) {
    const parser = FORMAT_PARSERS[f.type as keyof typeof FORMAT_PARSERS];
    if (!parser) continue;
    const v = doc.fields[name]?.value;
    if (typeof v !== "string" || v === "") continue; // presence is fields.required's job
    const r = parser(v);
    results.push(r.ok
      ? { checkId: "fields.formats", outcome: "passed", covers: [fieldRef(name)], proves: false }
      : { checkId: "fields.formats", outcome: "failed", covers: [fieldRef(name)], proves: false,
          location: { field: name }, message: r.reason });
  }
  return results;
};

/** Evaluate a structured rule (data from a fixed list, never code). */
export function runStructuredRule(rule: StructuredRule, label: string): CheckFn {
  const id = `rule:${label}`;
  return (doc) => {
    if (doc.rows.length === 0) return [{ checkId: id, outcome: "not_applicable", covers: [], proves: false }];
    return doc.rows.map((row, i): CheckResult => {
      const has = (c: string) => {
        const v = row[c]?.value;
        return v !== null && v !== undefined && v !== "" && v !== 0;
      };
      let ok: boolean;
      let covers: string[];
      switch (rule.kind) {
        case "exactly_one_of":
          covers = rule.columns.map((c) => cellRef(i, c));
          ok = rule.columns.filter(has).length === 1;
          break;
        case "at_most_one_of":
          covers = rule.columns.map((c) => cellRef(i, c));
          ok = rule.columns.filter(has).length <= 1;
          break;
        case "column_required":
          covers = [cellRef(i, rule.column)];
          ok = has(rule.column);
          break;
      }
      return ok
        ? { checkId: id, outcome: "passed", covers, proves: false, location: { row: i } }
        : { checkId: id, outcome: "failed", covers, proves: false, location: { row: i }, message: `${label}: fails on this row` };
    });
  };
}
