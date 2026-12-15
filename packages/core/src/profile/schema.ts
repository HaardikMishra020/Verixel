import { z } from "zod";

/**
 * A layout profile is data, never code: where the header fields are, which column is which, and
 * how rows start, continue and end. Hand-written in phase 1, proposed by the investigator in phase 3.
 */

const labels = z.array(z.string().min(1)).min(1);

const headerFieldSchema = z.object({
  /** Labels that precede the value on the same line, e.g. ["Account No", "A/c No"]. */
  labels,
  /** Which occurrence to take when the label appears more than once (closing balance: last). */
  occurrence: z.enum(["first", "last"]).default("first"),
  /**
   * For a two-part value such as a period ("01/04/2024 to 30/04/2024"): which part to take.
   * Parts are separated by "to", "-" or "–".
   */
  part: z.number().int().min(0).optional(),
});

const columnSchema = z.object({
  labels,
});

const lineMatch = z.object({
  /** Regex, matched case-insensitively against the whole line text. */
  lineMatches: z.string().optional(),
  /** Regex, matched case-insensitively against the narration column only. */
  narrationMatches: z.string().optional(),
});

const amountsSchema = z.discriminatedUnion("style", [
  /** Debit and credit in their own columns. */
  z.object({ style: z.literal("separate_columns") }),
  /** One amount column; direction from a Dr/Cr suffix or a sign (negative = debit). */
  z.object({ style: z.literal("single_column_signed"), column: z.string() }),
  /** One amount column plus a column that says DR or CR. */
  z.object({
    style: z.literal("single_column_with_type"),
    column: z.string(),
    typeColumn: z.string(),
    debitValues: z.array(z.string()).default(["DR", "D", "DEBIT"]),
    creditValues: z.array(z.string()).default(["CR", "C", "CREDIT"]),
  }),
]);

export const layoutProfileSchema = z.object({
  id: z.string(),
  documentType: z.string(),
  issuer: z.string(),
  layoutVersion: z.number().int().positive(),
  state: z.enum(["candidate", "trusted", "retired"]).default("candidate"),
  source: z.enum(["hand-written", "investigator", "map-correction"]).default("hand-written"),
  /** Text that identifies the issuer on the first pages, e.g. the bank's name. Any one is enough. */
  identify: z.object({ anyText: labels }),
  header: z.record(z.string(), headerFieldSchema).default({}),
  table: z.object({
    /** Column name (from the definition, or helper columns such as "amount" and "type") → header labels. */
    columns: z.record(z.string(), columnSchema),
    /** Columns whose labels must all be on one line for it to count as the table header. */
    headerRequires: z.array(z.string()).min(2),
    amounts: amountsSchema.default({ style: "separate_columns" }),
    /** A new row starts when this column reads as a date. */
    rowStartColumn: z.string().default("date"),
    /** Lines with no row start append their narration to the row above. */
    continuation: z.enum(["append_narration", "ignore"]).default("append_narration"),
    /** The text column continuation lines are appended to, and skip.narrationMatches looks at. */
    continuationColumn: z.string().default("narration"),
    /** Lines dropped: page totals, carried forward, opening balance rows. */
    skip: z.array(lineMatch).default([]),
    /** Lines that end the table on this page. */
    end: z.array(lineMatch).default([]),
  }),
});

export type LayoutProfile = z.output<typeof layoutProfileSchema>;
export type LayoutProfileInput = z.input<typeof layoutProfileSchema>;

export function defineLayoutProfile(input: LayoutProfileInput): LayoutProfile {
  return layoutProfileSchema.parse(input);
}
