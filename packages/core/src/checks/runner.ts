import type { DocumentTypeDefinition } from "../definition.js";
import { allRefs, getValue, type ExtractedDocument } from "../document.js";
import { fieldChecksums, fieldFormats, requiredFields, runStructuredRule } from "./fields.js";
import { groundingCheck } from "./grounding.js";
import type { StatementFacts } from "./cross.js";
import type { DocumentModel } from "../model.js";
import { PATTERN_MODULES } from "../patterns/index.js";
import { DEFAULT_CHECK_SETTINGS, type CheckFn, type CheckResult, type CheckSettings } from "./types.js";

/** Generic checks registry, by id. A new pattern adds its checks here; a new document type never does. */
export const CHECK_REGISTRY: Record<string, CheckFn> = {
  ...Object.assign({}, ...Object.values(PATTERN_MODULES).map((p) => p!.checks)),
  "fields.required": requiredFields,
  "fields.formats": fieldFormats,
  "fields.checksums": fieldChecksums,
};

/** Checks every definition gets, whether listed or not. */
const ALWAYS = ["fields.required", "fields.formats", "fields.checksums"];

export function runChecks(
  doc: ExtractedDocument,
  def: DocumentTypeDefinition,
  settings: CheckSettings = DEFAULT_CHECK_SETTINGS,
  context: { model?: DocumentModel; others?: StatementFacts[] } = {},
): CheckResult[] {
  const results: CheckResult[] = [];
  // Other documents of the same kind, when the caller has them and the pattern checks across documents.
  const cross = PATTERN_MODULES[def.pattern]?.crossDocument;
  if (context.others?.length && cross) results.push(...cross(doc, context.others, settings));
  // Grounding runs whenever the page is at hand: values must read verbatim from their elements.
  if (context.model) results.push(...groundingCheck(context.model)(doc, def, settings));
  const listed = def.checks.filter((c): c is string => typeof c === "string");
  for (const id of [...new Set([...ALWAYS, ...listed])]) {
    const fn = CHECK_REGISTRY[id];
    if (!fn) {
      results.push({ checkId: id, outcome: "could_not_run", covers: [], proves: false, message: `unknown check ${id}` });
      continue;
    }
    try {
      results.push(...fn(doc, def, settings));
    } catch (err) {
      results.push({ checkId: id, outcome: "could_not_run", covers: [], proves: false, message: String(err) });
    }
  }
  for (const c of def.checks) {
    if (typeof c === "string") continue;
    if (!c.compiled) {
      results.push({ checkId: `rule:${c.rule}`, outcome: "could_not_run", covers: [], proves: false,
        message: "plain-language rule not compiled yet" });
      continue;
    }
    results.push(...runStructuredRule(c.compiled, c.rule)(doc, def, settings));
  }
  return results;
}

// ── Statuses ────────────────────────────────────────────────────────────────

export type ValueStatus = "verified" | "needs_look" | "check_failed" | "cannot_check";

export interface StatusVerdict {
  status: ValueStatus;
  /** One line, shown in review. */
  reason: string;
}

const FLAG_REASON: Record<string, string> = {
  readings_disagree: "two readings disagree",
  single_reading: "read from a scan by OCR once; check it against the page",
  candidate_profile: "read with a layout no person has approved yet",
  new_hint: "rests on a learned item that is still a candidate",
  no_grounding: "not linked to a place on the page",
  unreadable: "text on the page could not be read as this field's type",
  same_place: "another field was read from the same place on the page; check which one this is",
};

/**
 * Confidence comes from checks, never from the model.
 * - Check failed: any covering result failed.
 * - Needs a look: a trust flag, an ungrounded value, a new/candidate profile, or a check that could not run.
 * - Verified: a proving check passed and nothing above applies.
 * - Cannot be checked: no proving check covers it.
 */
export function computeStatuses(doc: ExtractedDocument, results: CheckResult[]): Map<string, StatusVerdict> {
  const byRef = new Map<string, CheckResult[]>();
  for (const r of results) for (const ref of r.covers) {
    const list = byRef.get(ref) ?? [];
    list.push(r);
    byRef.set(ref, list);
  }

  const out = new Map<string, StatusVerdict>();
  for (const ref of allRefs(doc)) {
    const v = getValue(doc, ref)!;
    const rs = byRef.get(ref) ?? [];

    const failures = rs.filter((r) => r.outcome === "failed");
    if (failures.length) {
      // Prefer the failure on this value's own row; a balance that is only the "previous balance"
      // of a broken link below says so, since either side of the link may be the misread one.
      const row = ref.startsWith("row:") ? Number(ref.split(":")[1]) : undefined;
      const own = failures.find((r) => r.location?.row === row) ?? failures[0]!;
      const msg = own.message ?? `${own.checkId} failed`;
      const fromBelow = row !== undefined && own.location?.row !== undefined && own.location.row > row;
      out.set(ref, { status: "check_failed", reason: fromBelow ? `the next row's ${msg}` : msg });
      continue;
    }
    const attention = rs.find((r) => r.outcome === "attention");
    if (attention) {
      out.set(ref, { status: "needs_look", reason: attention.message ?? `${attention.checkId} needs a look` });
      continue;
    }
    const flag = v.flags?.[0];
    if (flag) {
      const reason = flag === "readings_disagree" && v.second !== undefined
        ? `two readings disagree: ${v.raw ?? "?"} and ${v.second}`
        : FLAG_REASON[flag] ?? flag;
      out.set(ref, { status: "needs_look", reason });
      continue;
    }
    const hasValue = v.value !== null && v.value !== undefined && v.value !== "";
    if (hasValue && v.grounding.length === 0) {
      out.set(ref, { status: "needs_look", reason: FLAG_REASON.no_grounding! });
      continue;
    }
    const couldNotRun = rs.find((r) => r.outcome === "could_not_run");
    if (couldNotRun) {
      out.set(ref, { status: "needs_look", reason: `a check could not run: ${couldNotRun.message ?? couldNotRun.checkId}` });
      continue;
    }
    const proven = rs.some((r) => r.outcome === "passed" && r.proves);
    const weak = rs.find((r) => r.outcome === "passed" && r.weak);
    if (!proven && weak) {
      out.set(ref, { status: "needs_look", reason: weak.message ?? "supported but not proved by a check" });
      continue;
    }
    if (!proven) {
      out.set(ref, { status: "cannot_check", reason: rs.length ? "only format checks cover this value" : "no check covers this value" });
      continue;
    }
    if (doc.profileState !== "trusted") {
      out.set(ref, { status: "needs_look", reason: FLAG_REASON.candidate_profile! });
      continue;
    }
    out.set(ref, { status: "verified", reason: "proved by a check" });
  }
  return out;
}

export function summarise(statuses: Map<string, StatusVerdict>): Record<ValueStatus, number> {
  const s: Record<ValueStatus, number> = { verified: 0, needs_look: 0, check_failed: 0, cannot_check: 0 };
  for (const v of statuses.values()) s[v.status]++;
  return s;
}
