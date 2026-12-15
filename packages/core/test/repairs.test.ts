import { describe, expect, it } from "vitest";
import {
  bankStatement, getValue, inject, readWithProfile, suggestRepairs, syntheticProfile, syntheticStatement,
  type ExtractedDocument, type Injection, type RepairSuggestion,
} from "../src/index.js";

const read = (model: Parameters<typeof readWithProfile>[0]) => readWithProfile(model, syntheticProfile, bankStatement).doc;

/** Apply a suggestion the way a reviewer's click would. */
function applied(doc: ExtractedDocument, s: RepairSuggestion): ExtractedDocument {
  const d = structuredClone(doc);
  if (s.insertRow) d.rows.splice(s.insertRow.at, 0, structuredClone(s.insertRow.row));
  for (const c of s.changes) {
    const [, r, col] = c.ref.split(":");
    if (c.ref.startsWith("field:")) d.fields[c.ref.slice(6)] = { ...d.fields[c.ref.slice(6)]!, value: c.after.value };
    else if (c.after.value == null) delete d.rows[Number(r)]![col!];
    else d.rows[Number(r)]![col!] = { ...(d.rows[Number(r)]![col!] ?? { grounding: [] }), value: c.after.value, raw: c.after.raw ?? undefined };
  }
  return d;
}

const money = (d: ExtractedDocument) => ({
  opening: d.fields.opening_balance?.value,
  rows: d.rows.map((r) => [r.date?.value, r.debit?.value ?? null, r.credit?.value ?? null, r.balance?.value]),
});

describe("repair suggestions", () => {
  it("suggests nothing on a clean statement", () => {
    const { model } = syntheticStatement({ rows: 20, seed: 5 });
    expect(suggestRepairs(read(model), bankStatement, { model })).toEqual([]);
  });

  it("swapped debit and credit: one suggestion that restores the row", () => {
    const { model } = syntheticStatement({ rows: 15, seed: 9 });
    const clean = read(model);
    const damaged = inject(model, { kind: "swap_columns", nth: 4 });
    const doc = read(damaged.model);
    const s = suggestRepairs(doc, bankStatement, { model: damaged.model });
    expect(s).toHaveLength(1);
    expect(s[0]!.kind).toBe("swapped_dr_cr");
    expect(money(applied(doc, s[0]!))).toEqual(money(clean));
  });

  it("a missed row: found on the page, grounded in its line, and restores the chain", () => {
    const { model } = syntheticStatement({ rows: 15, seed: 11 });
    const clean = read(model);
    const doc = structuredClone(clean);
    doc.rows.splice(6, 1); // the reader lost row 7, though its line is on the page
    const s = suggestRepairs(doc, bankStatement, { model });
    expect(s).toHaveLength(1);
    expect(s[0]!.kind).toBe("missed_row");
    expect(s[0]!.insertRow!.at).toBe(6);
    expect(s[0]!.insertRow!.row.balance!.grounding).toEqual(clean.rows[6]!.balance!.grounding);
    expect(money(applied(doc, s[0]!))).toEqual(money(clean));
  });

  it("misread digits: never a wrong suggestion, and most get one", () => {
    let suggested = 0, total = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const { model } = syntheticStatement({ rows: 14, seed });
      const clean = read(model);
      for (const target of ["debit", "credit", "balance", "opening_balance"] as const) {
        const inj: Injection = { kind: "misread_digit", target, nth: seed };
        const damaged = inject(model, inj);
        const doc = read(damaged.model);
        if (JSON.stringify(money(doc)) === JSON.stringify(money(clean))) continue; // no misread digit to change
        total++;
        const s = suggestRepairs(doc, bankStatement, { model: damaged.model });
        for (const one of s) {
          // Each suggestion, applied alone, must give back the true values.
          expect(money(applied(doc, one)), `${damaged.description}: ${one.explanation}`).toEqual(money(clean));
        }
        if (s.length) suggested++;
      }
    }
    expect(total).toBeGreaterThan(80);
    expect(suggested / total).toBeGreaterThan(0.6);
  });

  it("explains itself, with before and after", () => {
    const { model } = syntheticStatement({ rows: 12, seed: 3 });
    const damaged = inject(model, { kind: "misread_digit", target: "debit", nth: 2 });
    const doc = read(damaged.model);
    const [s] = suggestRepairs(doc, bankStatement, { model: damaged.model });
    expect(s?.kind).toBe("misread_digit");
    expect(s!.explanation).toMatch(/misread for a/);
    expect(s!.changes[0]!.before.raw).toBe(getValue(doc, s!.changes[0]!.ref)!.raw);
    expect(s!.fixes.length).toBeGreaterThan(0);
  });
});
