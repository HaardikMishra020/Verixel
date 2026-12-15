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

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The GSTIN check character (the 15th) for its first 14 characters. */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(first14[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36]!;
}

/**
 * GSTIN: two-digit state code, the holder's PAN, an entity number, "Z" (by default), and a check
 * character. Reading accepts the shape; `gstinChecksumOk` says whether the check character agrees,
 * which catches nearly every misread character.
 */
export function parseGstin(input: string): FormatParse {
  const v = normalise(input);
  return /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z][A-Z][0-9A-Z]$/.test(v) ? { ok: true, value: v } : { ok: false, reason: `not a GSTIN: "${input}"` };
}
export const gstinChecksumOk = (v: string) => v.length === 15 && gstinCheckChar(v.slice(0, 14)) === v[14];
