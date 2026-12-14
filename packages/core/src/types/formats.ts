/** Format checks for Indian identifiers. Each returns the normalised value or a reason. */

export type FormatParse = { ok: true; value: string } | { ok: false; reason: string };

function normalise(s: string): string {
  return s.replace(/[\s ]/g, "").toUpperCase();
}

/** IFSC: 4 letters (bank), a zero, 6 letters or digits (branch). */
export function parseIfsc(input: string): FormatParse {
  const v = normalise(input);
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v) ? { ok: true, value: v } : { ok: false, reason: `not an IFSC: "${input}"` };
}

/** PAN: 5 letters, 4 digits, 1 letter. */
export function parsePan(input: string): FormatParse {
  const v = normalise(input);
  return /^[A-Z]{5}\d{4}[A-Z]$/.test(v) ? { ok: true, value: v } : { ok: false, reason: `not a PAN: "${input}"` };
}

/** Account number: 6–20 digits, allowing spaces or dashes on the page; masked digits (X, *) allowed. */
export function parseAccountNumber(input: string): FormatParse {
  const v = input.replace(/[\s -]/g, "").toUpperCase();
  return /^[0-9X*]{6,20}$/.test(v) && /\d/.test(v)
    ? { ok: true, value: v }
    : { ok: false, reason: `not an account number: "${input}"` };
}
