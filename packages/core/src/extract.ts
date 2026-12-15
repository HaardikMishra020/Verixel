import { computeStatuses, runChecks, summarise, type StatusVerdict, type ValueStatus } from "./checks/runner.js";
import { DEFAULT_CHECK_SETTINGS, type CheckResult, type CheckSettings } from "./checks/types.js";
import type { DocumentTypeDefinition } from "./definition.js";
import { bankStatement } from "./definitions/bank-statement.js";
import { definitionOf } from "./definitions/index.js";
import type { ExtractedDocument, ExtractedValue } from "./document.js";
import type { DocumentModel, Element } from "./model.js";
import { matchProfile } from "./profile/match.js";
import { readWithProfile } from "./profile/reader.js";
import { applyRules, ruleInScope, type Rule, type RuleChange } from "./rules.js";
import type { StatementFacts } from "./checks/cross.js";
import { PATTERN_MODULES } from "./patterns/index.js";
import type { LayoutProfile } from "./profile/schema.js";

/**
 * Steps 5, 7 and 9 for one document model: match a layout profile, read with it by code, run the
 * checks and derive statuses. No model is called. With no profile the document is handed on as a
 * new layout (the investigator arrives in phase 3).
 */

export type ExtractionRun =
  | { outcome: "declined"; reason: string; notes: string[] }
  | { outcome: "new_layout"; reason: string; notes: string[] }
  | {
      outcome: "read";
      profile: LayoutProfile;
      fingerprint: string | null;
      doc: ExtractedDocument;
      results: CheckResult[];
      statuses: Map<string, StatusVerdict>;
      summary: Record<ValueStatus, number>;
      notes: string[];
      /** What rules changed on this document (empty when none applied). */
      ruleChanges: RuleChange[];
    };

export function extractDocument(
  model: DocumentModel,
  profiles: LayoutProfile[],
  /** The document's type, or "any": match every profile and read with the matched one's type. */
  type: DocumentTypeDefinition | "any" = bankStatement,
  settings: CheckSettings = DEFAULT_CHECK_SETTINGS,
  /** Read with this profile instead of matching one (a reviewer mapped the layout by hand). */
  forceProfile?: LayoutProfile,
  /** Rules; those in scope for the matched profile are applied to its rows. */
  rules: Rule[] = [],
): ExtractionRun {
  const notes: string[] = [];
  // Quality gate (step 3): picture pages cannot be read until OCR is set up; a poor one needs a better copy.
  // Picture pages OCR read have text_layer "ocr"; "none" is a picture that was not read.
  const pictures = model.pages.filter((p) => p.text_layer === "none" && p.page_type !== "blank");
  const poor = pictures.filter((p) => p.quality?.too_poor);
  if (model.pages.every((p) => p.text_layer === "none")) {
    if (poor.length) {
      const why = poor.map((p) => `page ${p.number}: ${p.quality!.issues.join("; ")}`).join(" · ");
      return { outcome: "declined", reason: `too poor to read, please upload a better copy (${why})`, notes };
    }
    return { outcome: "declined", reason: "a scan or photo that OCR could not read (OCR is switched off or found no text)", notes };
  }
  for (const p of poor) notes.push(`page ${p.number}: too poor to read (${p.quality!.issues.join("; ")}); ask for a better copy`);
  for (const p of pictures.filter((x) => !x.quality?.too_poor)) notes.push(`page ${p.number}: a picture that was not read`);
  const ocrPages = new Set(model.pages.filter((p) => p.text_layer === "ocr").map((p) => p.number));
  if (ocrPages.size) notes.push(`read by OCR: page${ocrPages.size > 1 ? "s" : ""} ${[...ocrPages].join(", ")}`);
  for (const p of model.pages) {
    if (p.text_layer === "distrusted") notes.push(`page ${p.number}: text layer distrusted (${(p.text_layer_notes ?? []).join("; ")})`);
    // Text against picture: a text layer that disagreed with the page was replaced by OCR of the picture.
    for (const n of p.text_layer_notes ?? []) if (n.startsWith("text layer does not match")) notes.push(`page ${p.number}: ${n}`);
  }
  // Page identification (step 2): terms and blank pages are not read. Covers are, for header fields.
  const skipped = model.pages.filter((p) => p.page_type === "terms" || p.page_type === "blank");
  for (const p of skipped) notes.push(`page ${p.number}: ${p.page_type} (${p.page_type_reason ?? ""}), not read`);
  const readable: DocumentModel = skipped.length
    ? { ...model, pages: model.pages.filter((p) => !skipped.includes(p)) }
    : model;
  const typed = model.pages.every((p) => p.page_type);
  const match = forceProfile
    ? { profile: forceProfile, fingerprint: null as string | null }
    : matchProfile(readable, profiles, type === "any" ? undefined : type.name);
  if (!match) {
    // Only bank statements have a page type of their own yet; another type is never declined here.
    if ((type === "any" || type.name === "bank_statement") && typed && !model.pages.some((p) => p.page_type === "statement")) {
      const kinds = model.pages.map((p) => `page ${p.number}: ${p.page_type}`).join(", ");
      return { outcome: "declined", reason: `no saved layout fits, and this does not look like a bank statement: no page has dated rows with amounts (${kinds})`, notes };
    }
    return { outcome: "new_layout", reason: "no saved layout profile fits this document", notes };
  }
  const def = type === "any" ? definitionOf(match.profile.documentType) : type;

  const read = readWithProfile(readable, match.profile, def);
  // Rules (5.1): structured changes to how rows are taken, in scope for this issuer and layout.
  const inScope = rules.filter((r) => ruleInScope(r, match.profile.issuer, match.profile.layoutVersion, def.name));
  const ruled = applyRules(read.doc, inScope, readable);
  read.doc = ruled.doc;
  if (ruled.changes.length) notes.push(`rules changed ${ruled.changes.length} thing(s): ${ruled.changes.slice(0, 3).map((c) => c.description).join("; ")}${ruled.changes.length > 3 ? "; …" : ""}`);
  // A page whose text layer is distrusted cannot verify anything read from it.
  const distrusted = new Set(model.pages.filter((p) => p.text_layer === "distrusted").map((p) => p.number));
  if (distrusted.size) {
    const flag = (v: { page?: number; flags?: string[] }) => {
      if (v.page !== undefined && distrusted.has(v.page)) v.flags = [...(v.flags ?? []), "readings_disagree"];
    };
    Object.values(read.doc.fields).forEach(flag);
    read.doc.rows.forEach((r) => Object.values(r).forEach(flag));
  }
  // One OCR reading cannot verify a value by itself: a second, independent reading must agree (4.4).
  if (ocrPages.size) {
    let agree = 0, differ = 0, single = 0;
    const elements = new Map(model.pages.filter((p) => ocrPages.has(p.number)).flatMap((p) => p.elements.map((e) => [e.id, e] as const)));
    const judge = (v: ExtractedValue) => {
      if (v.page === undefined || !ocrPages.has(v.page)) return;
      // An empty cell: the second reading only re-reads words the first one found, so it cannot
      // confirm that nothing is there.
      const r = v.grounding.length ? compareReadings(v.grounding, elements) : { outcome: "single" as const, second: undefined };
      if (r.outcome === "agree") { agree++; return; }
      if (r.outcome === "differ") { differ++; v.flags = [...(v.flags ?? []), "readings_disagree"]; v.second = r.second; return; }
      single++;
      v.flags = [...(v.flags ?? []), "single_reading"];
    };
    Object.values(read.doc.fields).forEach(judge);
    read.doc.rows.forEach((r) => Object.values(r).forEach(judge));
    notes.push(`second reading: ${agree} value(s) agree, ${differ} differ, ${single} read once`);
  }
  const results = runChecks(read.doc, def, settings, { model });
  const statuses = computeStatuses(read.doc, results);
  return {
    outcome: "read", profile: match.profile, fingerprint: read.fingerprint ?? match.fingerprint,
    doc: read.doc, results, statuses, summary: summarise(statuses), notes: [...notes, ...read.notes], ruleChanges: ruled.changes,
  };
}

/**
 * The two OCR readings of a value's words. "agree" only when every word was read twice and both
 * readings give the same text (spaces aside); "single" when any word has no second reading.
 */
export function compareReadings(grounding: string[], elements: Map<string, Element>): { outcome: "agree" | "differ" | "single"; second?: string } {
  const words: Element[] = [];
  for (const id of grounding) {
    const e = elements.get(id);
    if (!e) return { outcome: "single" };
    if (e.kind === "word") words.push(e);
    else for (const c of e.children ?? []) { const w = elements.get(c); if (w) words.push(w); }
  }
  if (!words.length || words.some((w) => w.second_text === undefined || w.second_text === null)) return { outcome: "single" };
  const first = words.map((w) => w.text).join(" ");
  const second = words.map((w) => w.second_text!).join(" ");
  const same = first.replace(/\s+/g, "") === second.replace(/\s+/g, "");
  return same ? { outcome: "agree" } : { outcome: "differ", second };
}

/**
 * Add the checks across statements (5.6) to a read: other statements of the same account, which
 * only the caller can load. Statuses and the summary are computed again with them.
 */
export function withOtherStatements<R extends Extract<ExtractionRun, { outcome: "read" }>>(
  run: R, def: DocumentTypeDefinition, others: StatementFacts[], settings: CheckSettings = DEFAULT_CHECK_SETTINGS,
): R {
  const check = PATTERN_MODULES[def.pattern]?.crossDocument;
  if (!others.length || !check) return run;
  const cross = check(run.doc, others, settings);
  if (!cross.length) return run;
  const results = [...run.results, ...cross];
  const statuses = computeStatuses(run.doc, results);
  const said = cross.filter((r) => r.outcome !== "passed" && r.message).map((r) => r.message!);
  const passed = cross.filter((r) => r.outcome === "passed").length;
  const note = `checked against ${others.length} other statement(s) of this account: ${passed} link(s) hold` + (said.length ? `; ${said.length} to look at` : "");
  return { ...run, results, statuses, summary: summarise(statuses), notes: [...run.notes, note] };
}
