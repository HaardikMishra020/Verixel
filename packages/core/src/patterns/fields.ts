import type { PatternModule } from "./types.js";

/**
 * Fields: a set of header fields, optionally with a table of items, tied together by arithmetic
 * (invoices, salary slips). Its arithmetic is written in the definition as structured rules
 * (row_product, column_sum_equals_field, fields_sum_equals), so a new fields type needs no code.
 * Every definition also gets the generic checks: required fields, formats and checksums.
 */
export const fieldsPattern: PatternModule = {
  name: "fields",
  needsTable: false,
  checks: {},
};
