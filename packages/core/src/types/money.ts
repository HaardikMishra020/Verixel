/**
 * Money is stored as whole paise in a safe integer. Parsing understands the conventions found on
 * Indian bank statements: lakh grouping (1,23,45,678.90), international grouping, a currency
 * marker (₹, Rs., INR), Dr/Cr suffixes or prefixes, brackets and leading or trailing signs.
 *
 * The parser never guesses: text that does not look like one amount is rejected with a reason.
 */

export type Direction = "dr" | "cr";

export type MoneyParse =
  | { ok: true; paise: number; direction?: Direction; negative: boolean }
  | { ok: false; reason: string };

const CURRENCY = /^(?:₹|rs\.?|inr)\s*/i;
const CURRENCY_TAIL = /\s*(?:₹|rs\.?|inr)$/i;
const DIRECTION_TAIL = /\s*\(?\s*(dr|cr|db|d|c)\.?\s*\)?$/i;
const DIRECTION_HEAD = /^(dr|cr)\.?\s+/i;

function toDirection(tag: string): Direction {
  const t = tag.toLowerCase();
  return t === "cr" || t === "c" ? "cr" : "dr";
}

/** Digits with optional grouping: none, Indian (x,xx,xxx) or international (x,xxx,xxx). */
function validGrouping(intPart: string): boolean {
  if (!intPart.includes(",")) return /^\d+$/.test(intPart);
  const groups = intPart.split(",");
  if (groups.some((g) => !/^\d+$/.test(g))) return false;
  const last = groups[groups.length - 1]!;
  if (last.length !== 3) return false;
  const first = groups[0]!;
  const middle = groups.slice(1, -1);
  const indian = first.length >= 1 && first.length <= 2 && middle.every((g) => g.length === 2);
  const international = first.length >= 1 && first.length <= 3 && middle.every((g) => g.length === 3);
  return indian || international;
}

export function parseMoney(input: string): MoneyParse {
  let s = input.replace(/ /g, " ").trim();
  if (s === "") return { ok: false, reason: "empty" };

  let direction: Direction | undefined;
  let negative = false;

  const head = s.match(DIRECTION_HEAD);
  if (head) {
    direction = toDirection(head[1]!);
    s = s.slice(head[0].length);
  }
  const tail = s.match(DIRECTION_TAIL);
  // Only treat a trailing letter as Dr/Cr when digits precede it.
  if (tail && /\d/.test(s.slice(0, tail.index))) {
    if (direction) return { ok: false, reason: "two direction markers" };
    direction = toDirection(tail[1]!);
    s = s.slice(0, tail.index).trim();
  }

  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith("-") || s.startsWith("−")) {
    negative = true;
    s = s.slice(1).trim();
  } else if (s.endsWith("-")) {
    negative = true;
    s = s.slice(0, -1).trim();
  } else if (s.startsWith("+")) {
    s = s.slice(1).trim();
  }

  s = s.replace(CURRENCY, "").replace(CURRENCY_TAIL, "").trim();
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1).trim();
  }
  s = s.replace(/\s+/g, "");

  const m = s.match(/^(\d[\d,]*)(?:\.(\d{1,2}))?$/) ?? s.match(/^()\.(\d{1,2})$/);
  if (!m) return { ok: false, reason: `not an amount: "${input}"` };
  const intPart = m[1] === "" ? "0" : m[1]!;
  if (!validGrouping(intPart)) return { ok: false, reason: `bad digit grouping: "${input}"` };

  const rupees = Number(intPart.replace(/,/g, ""));
  const fraction = (m[2] ?? "").padEnd(2, "0");
  const paise = rupees * 100 + Number(fraction || "0");
  if (!Number.isSafeInteger(paise)) return { ok: false, reason: "amount too large" };

  return { ok: true, paise, direction, negative };
}

/** Signed paise: credits and plain positives are positive; Dr, brackets and minus are negative. */
export function signedPaise(p: Extract<MoneyParse, { ok: true }>): number {
  const neg = p.negative !== (p.direction === "dr");
  return neg ? -p.paise : p.paise;
}

/** Format paise with Indian grouping: 123456789 → "12,34,567.89". */
export function formatPaise(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100).toString();
  const frac = (abs % 100).toString().padStart(2, "0");
  let grouped = rupees;
  if (rupees.length > 3) {
    const last3 = rupees.slice(-3);
    const rest = rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    grouped = `${rest},${last3}`;
  }
  return `${neg ? "-" : ""}${grouped}.${frac}`;
}

/** Money equality in paise with a rounding tolerance (one paisa by default). */
export function moneyEqual(a: number, b: number, tolerancePaise = 1): boolean {
  return Math.abs(a - b) <= tolerancePaise;
}
