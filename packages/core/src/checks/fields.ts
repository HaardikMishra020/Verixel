import { gstinChecksumOk, parseAccountNumber, parseGstin, parseIfsc, parsePan } from "../types/formats.js";
import { formatPaise, moneyEqual } from "../types/money.js";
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

const FORMAT_PARSERS = { ifsc: parseIfsc, pan: parsePan, account_number: parseAccountNumber, gstin: parseGstin } as const;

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

/**
 * Identifiers with a check character (GSTIN): a matching check character proves the value was read
 * right, since a misread character almost never keeps it; a mismatch fails it.
 */
export const fieldChecksums: CheckFn = (doc, def) => {
  const results: CheckResult[] = [];
  for (const [name, f] of Object.entries(def.fields)) {
    if (f.type !== "gstin") continue;
    const v = doc.fields[name]?.value;
    if (typeof v !== "string" || !parseGstin(v).ok) continue; // shape is fields.formats' job
    results.push(gstinChecksumOk(v)
      ? { checkId: "fields.checksums", outcome: "passed", covers: [fieldRef(name)], proves: true }
      : { checkId: "fields.checksums", outcome: "failed", covers: [fieldRef(name)], proves: false, location: { field: name },
          message: `${name} ${v}: its check character does not match, so a character is probably misread` });
  }
  return results;
};

const num = (v: unknown): number | null => (typeof v === "number" ? v : null);

/** Evaluate a structured rule (data from a fixed list, never code). */
export function runStructuredRule(rule: StructuredRule, label: string): CheckFn {
  const id = `rule:${label}`;
  return (doc, _def, settings) => {
    // Rules over the whole document.
    if (rule.kind === "column_sum_equals_field") {
      const cells = doc.rows.map((r) => num(r[rule.column]?.value));
      const total = num(doc.fields[rule.field]?.value);
      const covers = [...doc.rows.map((_, i) => cellRef(i, rule.column)), fieldRef(rule.field)];
      if (!doc.rows.length) return [{ checkId: id, outcome: "not_applicable", covers: [], proves: false, message: "no rows" }];
      if (total === null || cells.some((c) => c === null)) {
        return [{ checkId: id, outcome: "could_not_run", covers, proves: false, message: `${label}: a value is missing` }];
      }
      const sum = cells.reduce<number>((a, b) => a + b!, 0);
      return [moneyEqual(sum, total, settings.tolerancePaise)
        ? { checkId: id, outcome: "passed", covers, proves: true }
        : { checkId: id, outcome: "failed", covers, proves: false, location: { field: rule.field },
            message: `${rule.column} adds up to ${formatPaise(sum)}, ${rule.field} reads ${formatPaise(total)}` }];
    }
    if (rule.kind === "fields_sum_equals") {
      const covers = [...rule.fields, rule.equals].map(fieldRef);
      const total = num(doc.fields[rule.equals]?.value);
      if (total === null) return [{ checkId: id, outcome: "could_not_run", covers, proves: false, message: `${rule.equals} is missing` }];
      // An empty part counts as zero (an intra-state invoice has no IGST), but a part that is
      // there and unreadable stops the check.
      if (rule.fields.some((f) => doc.fields[f]?.raw && num(doc.fields[f]?.value) === null)) {
        return [{ checkId: id, outcome: "could_not_run", covers, proves: false, message: `${label}: a part could not be read` }];
      }
      const sum = rule.fields.reduce((a, f) => a + (num(doc.fields[f]?.value) ?? 0), 0);
      const present = covers.filter((ref) => doc.fields[ref.slice("field:".length)]?.raw);
      return [moneyEqual(sum, total, settings.tolerancePaise)
        ? { checkId: id, outcome: "passed", covers: present, proves: true }
        : { checkId: id, outcome: "failed", covers: present, proves: false, location: { field: rule.equals },
            message: `${rule.fields.join(" + ")} is ${formatPaise(sum)}, ${rule.equals} reads ${formatPaise(total)}` }];
    }
    if (doc.rows.length === 0) return [{ checkId: id, outcome: "not_applicable", covers: [], proves: false }];
    return doc.rows.map((row, i): CheckResult => {
      const has = (c: string) => {
        const v = row[c]?.value;
        return v !== null && v !== undefined && v !== "" && v !== 0;
      };
      if (rule.kind === "row_product") {
        const [a, b] = rule.columns;
        const covers = [cellRef(i, a), cellRef(i, b), cellRef(i, rule.equals)];
        const x = num(row[a]?.value), y = num(row[b]?.value), z = num(row[rule.equals]?.value);
        if (x === null || y === null || z === null) {
          return { checkId: id, outcome: "could_not_run", covers, proves: false, location: { row: i }, message: `${label}: a value is missing on this row` };
        }
        const expected = Math.round(x * y);
        return moneyEqual(expected, z, settings.tolerancePaise)
          ? { checkId: id, outcome: "passed", covers, proves: true, location: { row: i } }
          : { checkId: id, outcome: "failed", covers, proves: false, location: { row: i },
              message: `${a} × ${b} is ${formatPaise(expected)}, ${rule.equals} reads ${formatPaise(z)}` };
      }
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
