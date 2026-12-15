import { linesOf, type DocumentModel } from "../model.js";
import { findTableHeader, fingerprintHeader } from "./reader.js";
import { foldLabel } from "./text.js";
import type { LayoutProfile } from "./schema.js";

export interface ProfileMatch {
  profile: LayoutProfile;
  fingerprint: string;
  /** Columns of the profile found on the header line. */
  score: number;
}

const STATE_RANK = { trusted: 2, candidate: 1, retired: 0 } as const;

/**
 * Find the saved profile that fits this document: the issuer's text appears on the first pages and
 * the profile's table header is found on one line. A trusted match means the document is read by
 * code alone; no match sends it to the new-layout investigator (phase 3) or to review.
 */
export function matchProfile(model: DocumentModel, profiles: LayoutProfile[], documentType?: string): ProfileMatch | null {
  const firstPages = new Set(model.pages.slice(0, 2).map((p) => p.number));
  const lines = linesOf(model).filter((l) => firstPages.has(l.page));
  const text = ` ${foldLabel(lines.map((l) => l.text).join(" "))} `;

  let best: ProfileMatch | null = null;
  for (const profile of profiles) {
    if (profile.state === "retired") continue;
    if (documentType && profile.documentType !== documentType) continue;
    if (!profile.identify.anyText.some((s) => text.includes(` ${foldLabel(s)} `))) continue;
    for (const line of lines) {
      const hit = findTableHeader(line, profile);
      if (!hit) continue;
      const width = model.pages.find((p) => p.number === line.page)?.width;
      const m: ProfileMatch = { profile, fingerprint: fingerprintHeader(profile.issuer, hit, width), score: hit.columns.length };
      if (
        !best ||
        m.score > best.score ||
        (m.score === best.score && STATE_RANK[m.profile.state] > STATE_RANK[best.profile.state]) ||
        (m.score === best.score && m.profile.state === best.profile.state && m.profile.layoutVersion > best.profile.layoutVersion)
      ) best = m;
      break;
    }
  }
  return best;
}
