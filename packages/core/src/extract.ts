import { computeStatuses, runChecks, summarise, type StatusVerdict, type ValueStatus } from "./checks/runner.js";
import { DEFAULT_CHECK_SETTINGS, type CheckResult, type CheckSettings } from "./checks/types.js";
import type { DocumentTypeDefinition } from "./definition.js";
import { bankStatement } from "./definitions/bank-statement.js";
import type { ExtractedDocument } from "./document.js";
import type { DocumentModel } from "./model.js";
import { matchProfile } from "./profile/match.js";
import { readWithProfile } from "./profile/reader.js";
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
    };

export function extractDocument(
  model: DocumentModel,
  profiles: LayoutProfile[],
  def: DocumentTypeDefinition = bankStatement,
  settings: CheckSettings = DEFAULT_CHECK_SETTINGS,
  /** Read with this profile instead of matching one (a reviewer mapped the layout by hand). */
  forceProfile?: LayoutProfile,
): ExtractionRun {
  const notes: string[] = [];
  if (model.kind === "image" || model.pages.every((p) => p.text_layer === "none")) {
    return { outcome: "declined", reason: "no text layer: scans and photos are read from phase 4", notes };
  }
  for (const p of model.pages) {
    if (p.text_layer === "distrusted") notes.push(`page ${p.number}: text layer distrusted (${(p.text_layer_notes ?? []).join("; ")})`);
  }
  const match = forceProfile
    ? { profile: forceProfile, fingerprint: null as string | null }
    : matchProfile(model, profiles, def.name);
  if (!match) return { outcome: "new_layout", reason: "no saved layout profile fits this document", notes };

  const read = readWithProfile(model, match.profile, def);
  // A page whose text layer is distrusted cannot verify anything read from it.
  const distrusted = new Set(model.pages.filter((p) => p.text_layer === "distrusted").map((p) => p.number));
  if (distrusted.size) {
    const flag = (v: { page?: number; flags?: string[] }) => {
      if (v.page !== undefined && distrusted.has(v.page)) v.flags = [...(v.flags ?? []), "readings_disagree"];
    };
    Object.values(read.doc.fields).forEach(flag);
    read.doc.rows.forEach((r) => Object.values(r).forEach(flag));
  }
  const results = runChecks(read.doc, def, settings, { model });
  const statuses = computeStatuses(read.doc, results);
  return {
    outcome: "read", profile: match.profile, fingerprint: read.fingerprint ?? match.fingerprint,
    doc: read.doc, results, statuses, summary: summarise(statuses), notes: [...notes, ...read.notes],
  };
}
