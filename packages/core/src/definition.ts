import { z } from "zod";

/**
 * A document type is a definition, not a module. `defineDocumentType()` validates the definition
 * and returns it frozen. The engine reads definitions; it never names a document type.
 */

export const VALUE_TYPES = ["string", "text", "money", "date", "ifsc", "pan", "account_number", "number", "gstin"] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

export const PATTERNS = ["ledger", "fields", "hierarchy", "clauses"] as const;
export type Pattern = (typeof PATTERNS)[number];

const valueType = z.enum(VALUE_TYPES);

const fieldSchema = z.object({
  type: valueType,
  required: z.boolean().default(false),
  sensitive: z.boolean().default(false),
  describe: z.string().optional(),
  hint: z.string().optional(),
});

/** Column shorthand: "money" (required) or "money?" (optional); the parsed object form is accepted too. */
const columnSchema = z.union([
  z
    .string()
    .regex(new RegExp(`^(${VALUE_TYPES.join("|")})\\??$`), "unknown column type")
    .transform((s) => ({ type: s.replace(/\?$/, "") as ValueType, optional: s.endsWith("?") })),
  z.object({ type: valueType, optional: z.boolean() }),
]);

/**
 * Structured rules: a fixed list of conditions, as data. Plain-language rules compile to one of
 * these (phase 5: by the instruction interpreter, confirmed by a person). Never code.
 */
export const structuredRuleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exactly_one_of"), columns: z.array(z.string()).min(2) }),
  z.object({ kind: z.literal("at_most_one_of"), columns: z.array(z.string()).min(2) }),
  z.object({ kind: z.literal("column_required"), column: z.string() }),
  /** Per row: columns[0] × columns[1] = equals (quantity × rate = amount), rounded to the paisa. */
  z.object({ kind: z.literal("row_product"), columns: z.tuple([z.string(), z.string()]), equals: z.string() }),
  /** The column summed over all rows equals a field (line amounts add up to the taxable value). */
  z.object({ kind: z.literal("column_sum_equals_field"), column: z.string(), field: z.string() }),
  /** Fields that add up to another field; an empty one counts as zero (taxable + taxes = total). */
  z.object({ kind: z.literal("fields_sum_equals"), fields: z.array(z.string()).min(2), equals: z.string() }),
]);
export type StructuredRule = z.infer<typeof structuredRuleSchema>;

const checkRefSchema = z.union([
  z.string().regex(/^[a-z_]+\.[a-z_]+$/, "check ids look like pattern.name"),
  z.object({ rule: z.string().min(1), compiled: structuredRuleSchema.optional() }),
]);
export type CheckRef = z.infer<typeof checkRefSchema>;

export const definitionSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    version: z.number().int().positive(),
    pattern: z.enum(PATTERNS),
    issuerKind: z.string().optional(),
    fields: z.record(z.string(), fieldSchema),
    table: z
      .object({
        name: z.string(),
        columns: z.record(z.string(), columnSchema),
      })
      .optional(),
    checks: z.array(checkRefSchema).default([]),
    export: z.array(z.enum(["xlsx", "csv", "json"])).default(["xlsx", "csv"]),
  })
  .superRefine((def, ctx) => {
    if (def.pattern === "ledger" && !def.table) {
      ctx.addIssue({ code: "custom", message: "a ledger definition needs a table" });
    }
    const columns = def.table ? Object.keys(def.table.columns) : [];
    const fields = Object.keys(def.fields);
    for (const c of def.checks) {
      if (typeof c !== "object" || !c.compiled) continue;
      const r = c.compiled;
      const cols = r.kind === "row_product" ? [...r.columns, r.equals]
        : r.kind === "column_sum_equals_field" ? [r.column]
        : r.kind === "fields_sum_equals" ? []
        : "columns" in r ? r.columns : [r.column];
      const flds = r.kind === "column_sum_equals_field" ? [r.field] : r.kind === "fields_sum_equals" ? [...r.fields, r.equals] : [];
      for (const col of cols) if (!columns.includes(col)) ctx.addIssue({ code: "custom", message: `rule "${c.rule}" names unknown column "${col}"` });
      for (const f of flds) if (!fields.includes(f)) ctx.addIssue({ code: "custom", message: `rule "${c.rule}" names unknown field "${f}"` });
    }
  });

export type DocumentTypeDefinition = z.output<typeof definitionSchema>;
export type DocumentTypeInput = z.input<typeof definitionSchema>;

export function defineDocumentType(input: DocumentTypeInput): Readonly<DocumentTypeDefinition> {
  const parsed = definitionSchema.parse(input);
  return Object.freeze(parsed);
}
