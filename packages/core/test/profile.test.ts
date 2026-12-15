import { describe, expect, it } from "vitest";
import {
  bankStatement, computeStatuses, defineLayoutProfile, inject, matchProfile, readWithProfile, runChecks,
  scoreDocument, summarise, syntheticProfile, syntheticStatement, toExtractionOutput,
  type DocumentModel, type Injection,
} from "../src/index.js";

function extract(model: DocumentModel, profile = syntheticProfile) {
  const read = readWithProfile(model, profile, bankStatement);
  const results = runChecks(read.doc, bankStatement, undefined, { model });
  const statuses = computeStatuses(read.doc, results);
  return { ...read, results, statuses };
}

describe("reading a synthetic statement with its profile", () => {
  const { model, known } = syntheticStatement({ rows: 20, rowsPerPage: 8, seed: 7 });
  const r = extract(model);

  it("spans several pages", () => expect(model.pages.length).toBe(3));

  it("reads every value right", () => {
    const s = scoreDocument(known, toExtractionOutput(known.id, r.doc, r.statuses));
    expect(s).toMatchObject({ wrong: 0, rowsFound: 20, extraRows: 0 });
  });

  it("joins wrapped narrations and drops repeated headers and page totals", () => {
    expect(r.doc.rows).toHaveLength(20);
    const long = r.doc.rows.find((row) => String(row.narration!.value).startsWith("UPI/DR"));
    expect(long?.narration!.value).toBe("UPI/DR/412345678901/GROCER MART/YESB/grocer@okbank");
    expect(long?.narration!.grounding.length).toBeGreaterThan(1);
  });

  it("grounds every value in element IDs that read verbatim", () => {
    expect(r.results.filter((x) => x.checkId === "grounding.verbatim" && x.outcome !== "passed")).toEqual([]);
    const [id] = r.doc.fields.opening_balance!.grounding;
    const el = model.pages[0]!.elements.find((e) => e.id === id);
    expect(el?.text).toBe("10,000.00");
  });

  it("verifies every amount and balance, and nothing fails", () => {
    const sum = summarise(r.statuses);
    expect(sum.check_failed).toBe(0);
    expect(sum.needs_look).toBe(0);
    for (let i = 0; i < 20; i++) expect(r.statuses.get(`row:${i}:balance`)?.status).toBe("verified");
  });

  it("caps everything at Needs a look when the profile is a candidate", () => {
    const c = extract(model, { ...syntheticProfile, state: "candidate" });
    expect(summarise(c.statuses).verified).toBe(0);
  });
});

describe("matching a profile", () => {
  const { model } = syntheticStatement();
  const other = defineLayoutProfile({
    ...syntheticProfile, id: "other", issuer: "Other Bank", identify: { anyText: ["Other Bank"] },
  });

  it("matches the right issuer and layout, with a stable fingerprint", () => {
    const m = matchProfile(model, [other, syntheticProfile]);
    expect(m?.profile.id).toBe("synthetic-bank-v1");
    expect(m?.fingerprint).toMatch(/^synthetic_bank:[0-9a-f]{8}$/);
    expect(matchProfile(syntheticStatement({ seed: 99 }).model, [syntheticProfile])?.fingerprint).toBe(m?.fingerprint);
  });

  it("finds no profile for an unknown layout", () => {
    const renamed = defineLayoutProfile({
      ...syntheticProfile, id: "x",
      table: { ...syntheticProfile.table, columns: { ...syntheticProfile.table.columns, balance: { labels: ["Running Total"] } } },
    });
    expect(matchProfile(model, [renamed])).toBeNull();
    expect(matchProfile(model, [other])).toBeNull();
  });

  it("prefers a trusted profile over a candidate", () => {
    const cand = { ...syntheticProfile, id: "cand", state: "candidate" as const };
    expect(matchProfile(model, [cand, syntheticProfile])?.profile.id).toBe("synthetic-bank-v1");
  });
});

describe("reading sheets", () => {
  it("maps columns by header labels to cell columns", () => {
    const cell = (r: number, c: number, text: string) => ({ id: `s1-r${r}-c${c}`, kind: "cell" as const, text, row: r, col: c, source: "sheet" });
    const model: DocumentModel = { kind: "xlsx", sha256: "x", pages: [{ number: 1, text_layer: "trusted", elements: [
      cell(1, 1, "Synthetic Bank Ltd"),
      cell(2, 1, "Account No"), cell(2, 2, "000012345678"),
      cell(3, 1, "Opening Balance"), cell(3, 2, "1000.00"),
      cell(5, 1, "Date"), cell(5, 2, "Narration"), cell(5, 3, "Withdrawal"), cell(5, 4, "Deposit"), cell(5, 5, "Balance"),
      cell(6, 1, "2024-04-02"), cell(6, 2, "NEFT"), cell(6, 4, "500.00"), cell(6, 5, "1500.00"),
      cell(7, 1, "2024-04-03"), cell(7, 2, "UPI"), cell(7, 3, "100.00"), cell(7, 5, "1400.00"),
    ] }] };
    const { doc } = readWithProfile(model, syntheticProfile, bankStatement);
    expect(doc.fields.account_number!.value).toBe("000012345678");
    expect(doc.fields.opening_balance!.value).toBe(100000);
    expect(doc.rows.map((r) => [r.debit!.value, r.credit!.value, r.balance!.value])).toEqual([[null, 50000, 150000], [10000, null, 140000]]);
    expect(doc.rows[1]!.debit!.grounding).toEqual(["s1-r7-c3"]);
  });
});

describe("phase 1 exit: every injected error is caught", () => {
  const injections: Injection[] = [];
  for (let nth = 0; nth < 6; nth++) {
    injections.push(
      { kind: "misread_digit", target: "debit", nth },
      { kind: "misread_digit", target: "credit", nth },
      { kind: "misread_digit", target: "balance", nth },
      { kind: "swap_columns", nth },
      { kind: "drop_row", nth },
      { kind: "duplicate_row", nth },
    );
  }
  injections.push({ kind: "misread_digit", target: "opening_balance", nth: 0 });

  for (const seed of [3, 11]) {
    const { model, known } = syntheticStatement({ rows: 18, rowsPerPage: 7, seed });
    it.each(injections.map((inj) => [`${inj.kind}${"target" in inj ? `:${inj.target}` : ""} #${inj.nth} seed ${seed}`, inj] as const))(
      "%s",
      (_name, inj) => {
        const damaged = inject(model, inj);
        const r = extract(damaged.model);
        const s = scoreDocument(known, toExtractionOutput(known.id, r.doc, r.statuses));
        expect(s.wrong, damaged.description).toBeGreaterThan(0);
        expect(s.silentErrors, damaged.description).toBe(0);
        expect(summarise(r.statuses).check_failed, damaged.description).toBeGreaterThan(0);
      },
    );
  }
});

describe("review: corrections and re-checks", () => {
  const { model } = syntheticStatement({ rows: 10, rowsPerPage: 6, seed: 5 });

  it("a corrected misread clears the flag; a wrong correction raises one", async () => {
    const { correctedValue, recheck } = await import("../src/index.js");
    const damaged = inject(model, { kind: "misread_digit", target: "balance", nth: 2 });
    const r = extract(damaged.model);
    // A broken link flags both balances it joins; the misread one is where the chain disagrees.
    const n = (x: unknown) => (typeof x === "number" ? x : 0);
    const expectedAt = (i: number) =>
      n(r.doc.rows[i - 1]!.balance!.value) + n(r.doc.rows[i]!.credit!.value) - n(r.doc.rows[i]!.debit!.value);
    const row = r.doc.rows.findIndex((x, i) => i > 0 && r.statuses.get(`row:${i}:balance`)?.status === "check_failed"
      && expectedAt(i) !== x.balance!.value && expectedAt(i + 1) !== r.doc.rows[i + 1]?.balance?.value);
    const failedRef = `row:${row}:balance`;
    const prev = r.doc.rows[row]!.balance!;
    const truth = expectedAt(row);
    const { formatPaise } = await import("../src/index.js");
    const notFound = correctedValue(failedRef, { raw: formatPaise(truth) }, bankStatement, damaged.model, prev);
    expect(notFound.ok).toBe(false);
    const fixed = correctedValue(failedRef, { raw: formatPaise(truth), notOnPage: true, reason: "scan misread" }, bankStatement, damaged.model, prev);
    expect(fixed.ok).toBe(true);
    if (!fixed.ok) return;
    r.doc.rows[row]!.balance = fixed.value;
    const after = recheck(r.doc, bankStatement, damaged.model);
    expect(after.summary.check_failed).toBe(0);
    expect(after.statuses.get(failedRef)?.status).toBe("needs_look"); // not on the page: never Verified
  });

  it("finds a typed value on the page near its original place", async () => {
    const { findOnPage } = await import("../src/index.js");
    const r = extract(model);
    const v = r.doc.rows[3]!.balance!;
    expect(findOnPage(model, v.raw!, v.grounding)?.grounding).toEqual(v.grounding);
    expect(findOnPage(model, "9,99,99,999.99")).toBeNull();
  });
});

describe("map on the page", () => {
  it("a reviewer's mapping reads the synthetic statement as well as the hand-written profile", async () => {
    const { profileFromMapping, mappingFromProfile, extractDocument } = await import("../src/index.js");
    const { model, known } = syntheticStatement({ rows: 15, rowsPerPage: 6, seed: 8 });
    const r = profileFromMapping({
      issuer: "Synthetic Bank", identifyText: "Synthetic Bank Ltd",
      columns: { date: "Date", narration: "Narration", debit: "Withdrawal", credit: "Deposit", balance: "Balance" },
      header: { account_number: "Account No", ifsc: "IFSC", period_from: "Statement Period", period_to: "Statement Period",
                opening_balance: "Opening Balance", closing_balance: "Closing Balance" },
      skipLinesStarting: ["Page Total"], endLinesStarting: ["Closing Balance"],
    }, bankStatement);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.profile.state).toBe("candidate");
    expect(r.profile.header.period_to).toMatchObject({ part: 1 });
    const run = extractDocument(model, [], bankStatement, undefined, r.profile);
    expect(run.outcome).toBe("read");
    if (run.outcome !== "read") return;
    const s = scoreDocument(known, toExtractionOutput(known.id, run.doc, run.statuses));
    expect(s).toMatchObject({ wrong: 0, rowsFound: 15 });
    expect(run.summary.verified).toBe(0); // candidate: capped at Needs a look
    expect(mappingFromProfile(r.profile).skipLinesStarting).toEqual(["Page Total"]);
  });

  it("explains what is missing from a mapping", async () => {
    const { profileFromMapping } = await import("../src/index.js");
    const r = profileFromMapping({ issuer: "", columns: { narration: "Narration", debit: "Dr", amount: "Amt" } }, bankStatement);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual(expect.arrayContaining(["name the issuer (the bank)", "map the date column",
      "map either debit/credit columns or one amount column, not both"]));
  });
});

describe("continuation lines", () => {
  it("a dateless line with an amount stops the table on its page instead of joining the last row", async () => {
    const { profileFromMapping, extractDocument } = await import("../src/index.js");
    const { model, known } = syntheticStatement({ rows: 14, rowsPerPage: 8, seed: 41 });
    const r = profileFromMapping({
      issuer: "Synthetic Bank", identifyText: "Synthetic Bank Ltd",
      columns: { date: "Date", narration: "Narration", debit: "Withdrawal", credit: "Deposit", balance: "Balance" },
      header: { account_number: "Account No", ifsc: "IFSC", closing_balance: "Closing Balance", opening_balance: "Opening Balance",
                period_from: "Statement Period", period_to: "Statement Period" },
      // No skip or end rules: the page total and closing line must not leak into rows.
    }, bankStatement);
    if (!r.ok) throw new Error(r.errors.join());
    const run = extractDocument(model, [], bankStatement, undefined, r.profile);
    if (run.outcome !== "read") throw new Error(run.reason);
    const out = toExtractionOutput(known.id, run.doc, run.statuses);
    expect(scoreDocument(known, out)).toMatchObject({ wrong: 0, rowsFound: 14 });
    expect(out.rows.at(-1)!.narration!.value).toBe(known.rows.at(-1)!.narration);
    expect(run.notes.join(" ")).toMatch(/has an amount but no date/);
  });
});
