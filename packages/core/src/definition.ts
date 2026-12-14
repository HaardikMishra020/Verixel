import { z } from "zod";

/**
 * A document type is a definition, not a module. `defineDocumentType()` validates the definition
 * and returns it frozen. The engine reads definitions; it never names a document type.
 */

export const VALUE_TYPES = ["string", "text", "money", "date", "ifsc", "pan", "account_number", "number"] as const;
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
    for (const c of def.checks) {
      if (typeof c === "object" && c.compiled) {
        const cols = "columns" in c.compiled ? c.compiled.columns : [c.compiled.column];
        for (const col of cols) {
          if (!columns.includes(col)) {
            ctx.addIssue({ code: "custom", message: `rule "${c.rule}" names unknown column "${col}"` });
          }
        }
      }
    }
  });

export type DocumentTypeDefinition = z.output<typeof definitionSchema>;
export type DocumentTypeInput = z.input<typeof definitionSchema>;

export function defineDocumentType(input: DocumentTypeInput): Readonly<DocumentTypeDefinition> {
  const parsed = definitionSchema.parse(input);
  return Object.freeze(parsed);
}
