/** Labels compare without case, punctuation or extra spaces. */
export function normLabel(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/**
 * A label as OCR may see it: letters and digits a picture cannot tell apart are folded together
 * (l, i and 1; o and 0), so "Sl" read as "S1" still finds its column. For comparing labels only.
 */
export function foldLabel(s: string): string {
  return normLabel(s).replace(/[1i]/g, "l").replace(/0/g, "o");
}
