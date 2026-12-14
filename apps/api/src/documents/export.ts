import ExcelJS from "exceljs";
import type { ExtractedDocument } from "@verixel/core";

/** Exports: money as rupees with two decimals (debit and credit positive, balance signed), dates ISO. */

const rupees = (v: unknown) => (typeof v === "number" ? v / 100 : null);
const MONEY = new Set(["debit", "credit", "balance", "opening_balance", "closing_balance"]);
const DATES = new Set(["date", "value_date", "period_from", "period_to"]);

function cell(name: string, v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (MONEY.has(name)) return rupees(v);
  return v as string | number;
}

function csvEscape(v: string | number | null): string {
  if (v === null) return "";
  const s = typeof v === "number" ? v.toFixed(2) : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(doc: ExtractedDocument, columns: string[]): string {
  const lines = [columns.join(",")];
  for (const row of doc.rows) lines.push(columns.map((c) => csvEscape(cell(c, row[c]?.value))).join(","));
  return lines.join("\r\n") + "\r\n";
}

export async function toXlsx(doc: ExtractedDocument, fields: string[], columns: string[], meta: Record<string, string>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Verixel";
  const moneyFmt = "#,##,##0.00;[Red]-#,##,##0.00";

  const st = wb.addWorksheet("Statement");
  st.columns = [{ header: "Field", key: "f", width: 22 }, { header: "Value", key: "v", width: 30 }];
  for (const f of fields) {
    const v = cell(f, doc.fields[f]?.value);
    const r = st.addRow({ f, v: DATES.has(f) && typeof v === "string" ? new Date(`${v}T00:00:00Z`) : v });
    if (MONEY.has(f)) r.getCell("v").numFmt = moneyFmt;
    if (DATES.has(f)) r.getCell("v").numFmt = "dd-mm-yyyy";
  }
  st.addRow({});
  for (const [k, v] of Object.entries(meta)) st.addRow({ f: k, v });
  st.getRow(1).font = { bold: true };

  const tx = wb.addWorksheet("Transactions");
  tx.columns = columns.map((c) => ({
    header: c, key: c, width: c === "narration" ? 50 : 16,
    style: MONEY.has(c) ? { numFmt: moneyFmt } : DATES.has(c) ? { numFmt: "dd-mm-yyyy" } : {},
  }));
  for (const row of doc.rows) {
    tx.addRow(Object.fromEntries(columns.map((c) => {
      const v = cell(c, row[c]?.value);
      return [c, DATES.has(c) && typeof v === "string" ? new Date(`${v}T00:00:00Z`) : v];
    })));
  }
  tx.getRow(1).font = { bold: true };
  tx.views = [{ state: "frozen", ySplit: 1 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}
