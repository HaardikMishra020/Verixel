/** Paise → "12,34,567.89" (Indian grouping). */
export function formatPaise(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100).toString();
  const frac = (abs % 100).toString().padStart(2, "0");
  const grouped = rupees.length > 3
    ? `${rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${rupees.slice(-3)}`
    : rupees;
  return `${neg ? "-" : ""}${grouped}.${frac}`;
}

export const MONEY = new Set(["debit", "credit", "balance", "opening_balance", "closing_balance"]);
export const DATES = new Set(["date", "value_date", "period_from", "period_to"]);
export const TEXT = new Set(["narration"]);

/** Learn a document type's money, date and long-text names from its definition (sent with the document). */
export function registerTypes(types: Record<string, string> | undefined) {
  for (const [name, type] of Object.entries(types ?? {})) {
    if (type === "money") MONEY.add(name);
    if (type === "date") DATES.add(name);
    if (type === "text") TEXT.add(name);
  }
}

export function display(name: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (MONEY.has(name) && typeof value === "number") return formatPaise(value);
  if (DATES.has(name) && typeof value === "string") return value.split("-").reverse().join("-");
  return String(value);
}

export type Status = "verified" | "needs_look" | "check_failed" | "cannot_check";

/** Colour and an icon for every status, so it never relies on colour alone. */
export const STATUS: Record<Status, { label: string; icon: string; cls: string }> = {
  check_failed: { label: "Check failed", icon: "✕", cls: "st-failed" },
  needs_look: { label: "Needs a look", icon: "!", cls: "st-look" },
  verified: { label: "Verified", icon: "✓", cls: "st-ok" },
  cannot_check: { label: "Cannot be checked", icon: "–", cls: "st-none" },
};

export const label = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
