import type { DocumentTypeDefinition } from "../definition.js";
import { bankStatement } from "./bank-statement.js";
import { gstInvoice } from "./gst-invoice.js";

export { bankStatement } from "./bank-statement.js";
export { gstInvoice } from "./gst-invoice.js";

/** Every document type Verixel reads, by name. */
export const DEFINITIONS: Record<string, Readonly<DocumentTypeDefinition>> = {
  bank_statement: bankStatement,
  gst_invoice: gstInvoice,
};

export function definitionOf(name: string): Readonly<DocumentTypeDefinition> {
  const d = DEFINITIONS[name];
  if (!d) throw new Error(`unknown document type "${name}"`);
  return d;
}
