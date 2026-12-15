/**
 * Masking before a hosted model sees page text. The investigator needs labels and layout, not
 * identities: account-number-like digit runs (8+ digits, spaces or hyphens allowed) keep only their
 * last four digits, and e-mail addresses are replaced. Amounts stay readable, because the model has
 * to tell columns apart; they have commas or a decimal point, so they are not matched.
 *
 * Masking changes only what is sent. Values are always resolved by code from element IDs, so a
 * masked word can still be pointed at and is read unmasked by code.
 */
const LONG_DIGITS = /\d[\d \-]{6,}\d/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/g;

export function maskText(s: string): string {
  return s.replace(EMAIL, "[email]").replace(LONG_DIGITS, (run) => {
    const total = run.replace(/\D/g, "").length;
    if (total < 8) return run;
    let seen = 0;
    return run.replace(/\d/g, (d) => (++seen <= total - 4 ? "X" : d));
  });
}
