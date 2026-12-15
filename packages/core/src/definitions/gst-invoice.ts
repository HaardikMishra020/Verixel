import { defineDocumentType } from "../definition.js";

/**
 * A GST tax invoice (India), the first `fields` type. Added by definition only: its arithmetic is
 * structured rules, its identifiers are GSTINs with check characters.
 */
export const gstInvoice = defineDocumentType({
  name: "gst_invoice",
  version: 1,
  pattern: "fields",
  issuerKind: "seller",
  fields: {
    invoice_number: { type: "string", required: true, describe: "The invoice number", hint: "Labelled Invoice No or Bill No" },
    invoice_date: { type: "date", required: true, describe: "The invoice date" },
    seller_name: { type: "string", describe: "The seller's name, usually at the top" },
    seller_gstin: { type: "gstin", required: true, describe: "The seller's GSTIN", hint: "15 characters; the first GSTIN on the page" },
    buyer_name: { type: "string", sensitive: true, describe: "The buyer's name, after Bill To" },
    buyer_gstin: { type: "gstin", describe: "The buyer's GSTIN, if a business" },
    place_of_supply: { type: "string", describe: "The state of supply" },
    taxable_value: { type: "money", required: true, describe: "Total before tax" },
    cgst: { type: "money", describe: "Central tax (intra-state supply)" },
    sgst: { type: "money", describe: "State tax (intra-state supply)" },
    igst: { type: "money", describe: "Integrated tax (inter-state supply)" },
    total: { type: "money", required: true, describe: "Invoice total including tax" },
  },
  table: {
    name: "items",
    columns: {
      line_no: "number",
      description: "text",
      hsn: "string?",
      quantity: "number",
      rate: "money",
      amount: "money",
    },
  },
  checks: [
    { rule: "quantity times rate is the amount", compiled: { kind: "row_product", columns: ["quantity", "rate"], equals: "amount" } },
    { rule: "item amounts add up to the taxable value", compiled: { kind: "column_sum_equals_field", column: "amount", field: "taxable_value" } },
    { rule: "taxable value plus taxes is the total", compiled: { kind: "fields_sum_equals", fields: ["taxable_value", "cgst", "sgst", "igst"], equals: "total" } },
  ],
  export: ["xlsx", "csv"],
});
