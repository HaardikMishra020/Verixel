import { LEDGER_CHECKS } from "../checks/ledger.js";
import { crossStatementChecks } from "../checks/cross.js";
import type { ExtractedValue, Row } from "../document.js";
import { normLabel } from "../profile/text.js";
import type { PatternModule } from "./types.js";

/**
 * Ledger: header fields plus dated movements that must add up (bank statements, later card and
 * loan statements). Debit and credit are read in one of three styles the profile names: their own
 * columns, one signed column, or one column with a DR/CR column beside it.
 */
export const ledgerPattern: PatternModule = {
  name: "ledger",
  needsTable: true,
  checks: LEDGER_CHECKS,
  typeRow: ({ cell, typed, profile, def, page }) => {
    const row: Row = {};
    for (const [name, col] of Object.entries(def.table?.columns ?? {})) {
      if (name === "debit" || name === "credit") continue;
      row[name] = typed(col.type, cell(name));
    }
    const a = profile.table.amounts;
    if (a.style === "separate_columns") {
      row.debit = typed("money", cell("debit"), { absolute: true });
      row.credit = typed("money", cell("credit"), { absolute: true });
      return row;
    }
    const amount = typed("money", cell(a.column));
    const empty: ExtractedValue = { value: null, grounding: [], page };
    let isDebit: boolean | null = null;
    if (a.style === "single_column_signed") {
      isDebit = typeof amount.value === "number" ? amount.value < 0 : null;
    } else {
      const typeText = normLabel((cell(a.typeColumn) ?? []).map((t) => t.text).join(" ")).toUpperCase();
      if (a.debitValues.map((x) => x.toUpperCase()).includes(typeText)) isDebit = true;
      else if (a.creditValues.map((x) => x.toUpperCase()).includes(typeText)) isDebit = false;
    }
    const abs = typeof amount.value === "number" ? { ...amount, value: Math.abs(amount.value) } : amount;
    if (isDebit === null) {
      row.debit = { ...abs, flags: [...(abs.flags ?? []), "unreadable"] };
      row.credit = empty;
    } else {
      row.debit = isDebit ? abs : empty;
      row.credit = isDebit ? empty : abs;
    }
    return row;
  },
  crossDocument: crossStatementChecks,
};
