import type { DocumentTypeDefinition } from "../definition.js";
import type { ExtractedDocument } from "../document.js";

/**
 * "Could not run" never counts as passed. "Attention" is not a failure: nothing is wrong in itself,
 * but a person should look (a gap between statements, a transaction on two statements).
 */
export type CheckOutcome = "passed" | "failed" | "not_applicable" | "could_not_run" | "attention";

export interface CheckResult {
  checkId: string;
  outcome: CheckOutcome;
  /** Values this result looked at. A failure marks each one Check failed. */
  covers: string[];
  /**
   * True when this passing result would have failed had any covered value been wrong
   * (arithmetic). Format and presence checks never prove a value; they can only fail it.
   */
  proves: boolean;
  /**
   * A passing result that supports its values without proving each one (totals agree, but there
   * is no running balance to pin each row). Caps covered values at Needs a look.
   */
  weak?: boolean;
  /** Where it happened, e.g. { row: 41 }. */
  location?: { row?: number; field?: string };
  message?: string;
}

export interface CheckSettings {
  /**
   * Allowed difference in arithmetic checks. Zero by default: printed amounts are exact, and the
   * error-injection test showed a one-paisa tolerance lets a misread last digit (5 for 6) pass
   * silently. Raise it only for a layout that prints rounded computed values.
   */
  tolerancePaise: number;
}

export const DEFAULT_CHECK_SETTINGS: CheckSettings = { tolerancePaise: 0 };

export type CheckFn = (
  doc: ExtractedDocument,
  def: DocumentTypeDefinition,
  settings: CheckSettings,
) => CheckResult[];
