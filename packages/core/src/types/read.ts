import type { ValueType } from "../definition.js";
import { parseDate } from "./date.js";
import { parseAccountNumber, parseGstin, parseIfsc, parsePan } from "./formats.js";
import { parseMoney, signedPaise } from "./money.js";

export type ReadResult = { ok: true; value: string | number } | { ok: false; reason: string };

/**
 * Turn page text into a typed value. Code formats every value; a model never does.
 * `money` is read as signed paise (Dr, brackets and minus are negative). For debit and credit
 * columns the reader takes the absolute amount: the column already says the direction.
 */
export function readTyped(type: ValueType, raw: string, opts: { absolute?: boolean } = {}): ReadResult {
  switch (type) {
    case "money": {
      const p = parseMoney(raw);
      if (!p.ok) return p;
      return { ok: true, value: opts.absolute ? p.paise : signedPaise(p) };
    }
    case "date": {
      const d = parseDate(raw);
      return d.ok ? { ok: true, value: d.iso } : d;
    }
    case "ifsc": {
      const r = parseIfsc(raw);
      return r.ok ? { ok: true, value: r.value } : r;
    }
    case "pan": {
      const r = parsePan(raw);
      return r.ok ? { ok: true, value: r.value } : r;
    }
    case "gstin": {
      const r = parseGstin(raw);
      return r.ok ? { ok: true, value: r.value } : r;
    }
    case "account_number": {
      const r = parseAccountNumber(raw);
      return r.ok ? { ok: true, value: r.value } : r;
    }
    case "number": {
      const n = Number(raw.replace(/,/g, "").trim());
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, reason: `not a number: "${raw}"` };
    }
    case "string":
    case "text":
      return { ok: true, value: raw.replace(/\s+/g, " ").trim() };
  }
}
