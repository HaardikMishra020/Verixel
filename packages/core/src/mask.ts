import type { DocumentTypeDefinition } from "./definition.js";
import type { ExtractedDocument } from "./document.js";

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

/**
 * The values of a document's sensitive fields (the definition marks them `sensitive: true`, e.g. the
 * account number and the holder's name), for masking wherever the text is not needed.
 */
export function sensitiveValues(doc: ExtractedDocument, def: DocumentTypeDefinition): { field: string; text: string }[] {
  const out: { field: string; text: string }[] = [];
  for (const [name, spec] of Object.entries(def.fields)) {
    if (!(spec as { sensitive?: boolean }).sensitive) continue;
    const v = doc.fields[name];
    for (const t of [v?.raw, typeof v?.value === "string" ? v.value : undefined]) {
      if (t && t.trim().length >= 3 && !out.some((o) => o.text === t.trim())) out.push({ field: name, text: t.trim() });
    }
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Mask known sensitive values (case and spacing ignored) as [field], then digit runs and e-mails. */
export function maskSensitive(s: string, known: { field: string; text: string }[] = []): string {
  let out = s;
  // Longest first, so a full name is masked before a part of it.
  for (const k of [...known].sort((a, b) => b.text.length - a.text.length)) {
    const pattern = k.text.trim().split(/\s+/).map(escape).join("\\s+");
    out = out.replace(new RegExp(pattern, "gi"), `[${k.field}]`);
  }
  return maskText(out);
}

/** For log lines: anything that may carry page text goes through here. */
export const maskForLog = (s: string, known: { field: string; text: string }[] = []) => maskSensitive(s, known);
