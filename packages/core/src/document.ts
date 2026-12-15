/**
 * The extracted document: every value carries its grounding (element IDs on the page) and any
 * flags that lower trust. Typed values: money in signed paise, dates as ISO strings.
 */

export type TrustFlag =
  | "readings_disagree" // two independent readings differ
  | "single_reading" // read once by OCR; a second, independent reading has not confirmed it
  | "candidate_profile" // read with a profile no person has approved yet
  | "new_hint" // rests on a learned item that is still a candidate
  | "no_grounding" // set by code when grounding is missing
  | "unreadable" // text was found on the page but did not read as the field's type
  | "same_place"; // another field was read from the same place on the page: the reader mixed them up

export interface ExtractedValue<T = unknown> {
  /** Text as it appears on the page. */
  raw?: string;
  value: T | null;
  /** Element IDs the value resolves to. Empty means ungrounded: never Verified. */
  grounding: string[];
  page?: number;
  flags?: TrustFlag[];
  /** OCR values: what the second reading saw, when it differs from `raw`. */
  second?: string;
}

export type Row = Record<string, ExtractedValue>;

export interface ExtractedDocument {
  documentType: string;
  version: number;
  fields: Record<string, ExtractedValue>;
  rows: Row[];
  /** State of the profile that read the document: candidate or none caps everything at Needs a look. */
  profileState: "trusted" | "candidate" | "none";
}

/** Value references used by checks and statuses: "field:opening_balance", "row:12:debit". */
export const fieldRef = (name: string) => `field:${name}`;
export const cellRef = (row: number, column: string) => `row:${row}:${column}`;

export function getValue(doc: ExtractedDocument, ref: string): ExtractedValue | undefined {
  const [kind, a, b] = ref.split(":");
  if (kind === "field") return doc.fields[a!];
  if (kind === "row") return doc.rows[Number(a)]?.[b!];
  return undefined;
}

export function allRefs(doc: ExtractedDocument): string[] {
  const refs = Object.keys(doc.fields).map(fieldRef);
  doc.rows.forEach((row, i) => {
    for (const col of Object.keys(row)) refs.push(cellRef(i, col));
  });
  return refs;
}
