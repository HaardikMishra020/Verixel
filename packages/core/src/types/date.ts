/**
 * Dates on Indian statements are day-first. Parsing returns an ISO date (YYYY-MM-DD) or a reason.
 * Supported: 05/04/2024, 05-04-2024, 05.04.2024, 05/04/24, 5-Apr-2024, 05 Apr 2024, 05-APR-24,
 * 05 April 2024, Apr 5, 2024, 2024-04-05.
 */

export type DateParse = { ok: true; iso: string } | { ok: false; reason: string };

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function monthFromName(name: string): number | undefined {
  const n = name.toLowerCase().replace(/\.$/, "");
  return MONTHS[n] ?? MONTHS[n.slice(0, 3)];
}

/** Two-digit years: 00–69 → 2000s, 70–99 → 1900s. */
function fullYear(y: string): number {
  const n = Number(y);
  if (y.length === 4) return n;
  return n < 70 ? 2000 + n : 1900 + n;
}

function build(y: number, m: number, d: number, input: string): DateParse {
  if (m < 1 || m > 12) return { ok: false, reason: `month out of range: "${input}"` };
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return { ok: false, reason: `no such date: "${input}"` };
  }
  return { ok: true, iso: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` };
}

export function parseDate(input: string): DateParse {
  const s = input.replace(/ /g, " ").trim();
  if (s === "") return { ok: false, reason: "empty" };

  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return build(Number(m[1]), Number(m[2]), Number(m[3]), input);

  m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2}|\d{4})$/);
  if (m) return build(fullYear(m[3]!), Number(m[2]), Number(m[1]), input);

  m = s.match(/^(\d{1,2})[\s\-/.]*([A-Za-z]{3,9}\.?)[\s\-/.,]*(\d{2}|\d{4})$/);
  if (m) {
    const month = monthFromName(m[2]!);
    if (!month) return { ok: false, reason: `unknown month: "${input}"` };
    return build(fullYear(m[3]!), month, Number(m[1]), input);
  }

  m = s.match(/^([A-Za-z]{3,9}\.?)\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) {
    const month = monthFromName(m[1]!);
    if (!month) return { ok: false, reason: `unknown month: "${input}"` };
    return build(Number(m[3]), month, Number(m[2]), input);
  }

  return { ok: false, reason: `not a date: "${input}"` };
}
