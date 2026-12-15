import type { DocumentModel, Page } from "../model.js";
import { defineLayoutProfile, type LayoutProfile } from "../profile/schema.js";
import type { KnownAnswer } from "../scoring/scorer.js";
import { gstinCheckChar } from "../types/formats.js";
import { formatPaise } from "../types/money.js";
import { PageBuilder, wrap } from "./synthetic.js";

/**
 * Made-up GST invoices from an invented seller, for the second document type's known answers.
 * Intra-state invoices carry CGST and SGST at 9% each; inter-state ones IGST at 18%. Item
 * descriptions wrap; a long invoice carries its items table onto a second page.
 */

const CHAR = 5.5;
const w = (s: string) => s.length * CHAR;
export const INVOICE_LAYOUT = {
  columns: {
    line_no: { x: 40, label: "Sl" },
    description: { x: 70, label: "Description" },
    hsn: { x: 280, label: "HSN" },
    quantity: { x: 340, label: "Qty" },
    rate: { x: 400, label: "Rate" },
    amount: { x: 480, label: "Amount" },
  },
  wrapChars: 36,
} as const;
// Numbers are right-aligned under their header labels, as on most invoices.
const right = (col: keyof typeof INVOICE_LAYOUT.columns) => INVOICE_LAYOUT.columns[col].x + w(INVOICE_LAYOUT.columns[col].label);

export const syntheticInvoiceProfile: LayoutProfile = defineLayoutProfile({
  id: "synthetic-traders-invoice-v1",
  documentType: "gst_invoice",
  issuer: "Synthetic Traders",
  layoutVersion: 1,
  state: "trusted",
  identify: { anyText: ["Synthetic Traders Pvt Ltd"] },
  header: {
    invoice_number: { labels: ["Invoice No"] },
    invoice_date: { labels: ["Invoice Date"] },
    seller_name: { labels: ["From"] },
    seller_gstin: { labels: ["GSTIN"], occurrence: "first" },
    buyer_name: { labels: ["Bill To"] },
    buyer_gstin: { labels: ["GSTIN"], occurrence: "last" },
    place_of_supply: { labels: ["Place of Supply"] },
    taxable_value: { labels: ["Taxable Value"] },
    cgst: { labels: ["CGST @ 9%"] },
    sgst: { labels: ["SGST @ 9%"] },
    igst: { labels: ["IGST @ 18%"] },
    total: { labels: ["Invoice Total"] },
  },
  table: {
    columns: Object.fromEntries(Object.entries(INVOICE_LAYOUT.columns).map(([k, c]) => [k, { labels: [c.label] }])),
    headerRequires: ["line_no", "description", "amount"],
    rowStartColumn: "line_no",
    continuationColumn: "description",
    end: [{ lineMatches: "^Taxable Value" }],
  },
});

const ITEMS = [
  ["Steel brackets, galvanised, 40 mm", "7326"], ["Copper wire 2.5 sq mm, 90 m coil", "8544"],
  ["LED panel light 18 W, cool white, recessed", "9405"], ["PVC conduit pipe 25 mm", "3917"],
  ["Modular switch 6 A", "8536"], ["Annual maintenance service for electrical fittings", "9987"],
  ["Distribution board 8 way", "8537"], ["Cable ties, nylon, pack of 100", "3926"],
] as const;
const STATES = [["27", "Maharashtra"], ["29", "Karnataka"], ["33", "Tamil Nadu"], ["07", "Delhi"]] as const;
const BUYERS = ["Acme Builders LLP", "Northwind Interiors", "Blue Lotus Facilities"];

function gstin(state: string, rand: () => number): string {
  const L = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const pick = () => L[Math.floor(rand() * 26)]!;
  const pan = `${pick()}${pick()}${pick()}P${pick()}${String(1000 + Math.floor(rand() * 9000))}${pick()}`;
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckChar(first14);
}

export interface SyntheticInvoiceOptions { seed?: number; items?: number; itemsPerPage?: number }

export function syntheticInvoice(opts: SyntheticInvoiceOptions = {}): { model: DocumentModel; known: KnownAnswer } {
  const { seed = 1, items: n = 4, itemsPerPage = 12 } = opts;
  let state = (seed * 7919) >>> 0 || 1;
  const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const C = INVOICE_LAYOUT.columns;

  const sellerState = STATES[0]!;
  const buyerState = STATES[Math.floor(rand() * STATES.length)]!;
  const intra = buyerState[0] === sellerState[0];
  const sellerGstin = gstin(sellerState[0], rand);
  const buyerGstin = gstin(buyerState[0], rand);
  const buyer = BUYERS[Math.floor(rand() * BUYERS.length)]!;
  const invoiceNo = `ST/24-25/${String(100 + seed).padStart(4, "0")}`;
  const day = 1 + Math.floor(rand() * 27);
  const date = `2024-05-${String(day).padStart(2, "0")}`;

  const rows: KnownAnswer["rows"] = [];
  for (let i = 0; i < n; i++) {
    const [description, hsn] = ITEMS[Math.floor(rand() * ITEMS.length)]!;
    const quantity = 1 + Math.floor(rand() * 40);
    const rate = Math.round((20 + rand() * 2_500) * 100);
    rows.push({ line_no: i + 1, description, hsn, quantity, rate, amount: quantity * rate });
  }
  const taxable = rows.reduce((a, r) => a + (r.amount as number), 0);
  const cgst = intra ? Math.round(taxable * 0.09) : null;
  const sgst = intra ? Math.round(taxable * 0.09) : null;
  const igst = intra ? null : Math.round(taxable * 0.18);
  const total = taxable + (cgst ?? 0) + (sgst ?? 0) + (igst ?? 0);

  const pages: Page[] = [];
  let page = new PageBuilder(1);
  page.line(40, [[40, "TAX INVOICE"], [400, "Synthetic Traders Pvt Ltd"]]);
  page.line(60, [[40, "From: Synthetic Traders Pvt Ltd"]]);
  page.line(75, [[40, `GSTIN: ${sellerGstin}`]]);
  page.line(90, [[40, `Invoice No: ${invoiceNo}`], [330, `Invoice Date: ${date.split("-").reverse().join("/")}`]]);
  page.line(110, [[40, `Bill To: ${buyer}`]]);
  page.line(125, [[40, `GSTIN: ${buyerGstin}`]]);
  page.line(140, [[40, `Place of Supply: ${buyerState[1]}`]]);
  const header = (b: PageBuilder, y: number) => b.line(y, Object.values(C).map((c) => [c.x, c.label] as [number, string]));
  header(page, 170);
  let y = 190;
  let onPage = 0;
  for (const r of rows) {
    if (onPage === itemsPerPage) {
      pages.push(page.build());
      page = new PageBuilder(pages.length + 1);
      page.line(40, [[40, "Synthetic Traders Pvt Ltd"], [470, `Page ${pages.length + 1}`]]);
      header(page, 70);
      y = 90; onPage = 0;
    }
    const parts = wrap(r.description as string, INVOICE_LAYOUT.wrapChars);
    page.line(y, [
      [C.line_no.x, String(r.line_no)], [C.description.x, parts[0]!], [C.hsn.x, r.hsn as string],
      [right("quantity"), String(r.quantity), "right"], [right("rate"), formatPaise(r.rate as number), "right"],
      [right("amount"), formatPaise(r.amount as number), "right"],
    ]);
    for (const extra of parts.slice(1)) { y += 11; page.line(y, [[C.description.x, extra]]); }
    y += 15; onPage++;
  }
  const line = (label: string, v: number) => { page.line(y, [[300, label], [right("amount"), formatPaise(v), "right"]]); y += 15; };
  y += 10;
  line("Taxable Value", taxable);
  if (intra) { line("CGST @ 9%", cgst!); line("SGST @ 9%", sgst!); } else line("IGST @ 18%", igst!);
  line("Invoice Total", total);
  page.line(y + 20, [[40, "This is a computer generated invoice."]]);
  pages.push(page.build());

  const id = `invoice-${seed}-${n}`;
  return {
    model: { kind: "pdf", sha256: `synthetic-${id}`, pages },
    known: {
      id, file: "(generated)", issuer: "Synthetic Traders", fileKind: "pdf_text", documentType: "gst_invoice",
      fields: {
        invoice_number: invoiceNo, invoice_date: date, seller_name: "Synthetic Traders Pvt Ltd", seller_gstin: sellerGstin,
        buyer_name: buyer, buyer_gstin: buyerGstin, place_of_supply: buyerState[1],
        taxable_value: taxable, cgst, sgst, igst, total,
      },
      rows,
    },
  };
}
