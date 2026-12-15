import type { Pattern } from "../definition.js";
import { fieldsPattern } from "./fields.js";
import { ledgerPattern } from "./ledger.js";
import type { PatternModule } from "./types.js";

export type { PatternModule } from "./types.js";

/** The patterns the engine knows. "hierarchy" and "clauses" arrive with their first document types. */
export const PATTERN_MODULES: Partial<Record<Pattern, PatternModule>> = {
  ledger: ledgerPattern,
  fields: fieldsPattern,
};

export function patternOf(name: Pattern): PatternModule {
  const p = PATTERN_MODULES[name];
  if (!p) throw new Error(`pattern "${name}" is not built yet`);
  return p;
}
