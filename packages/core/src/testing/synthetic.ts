import type { DocumentModel, Element, Page } from "../model.js";
import { defineLayoutProfile, type LayoutProfile } from "../profile/schema.js";
import type { KnownAnswer } from "../scoring/scorer.js";
import { formatPaise } from "../types/money.js";

/**
 * Made-up statements for tests and demos. They imitate the shape of a text-layer PDF statement
 * (words with positions, a repeated table header, wrapped narrations, page totals, a closing line)
 * from an invented bank. No real bank's layout or data.
 */

export const SYNTHETIC_LAYOUT = {
  width: 595,
  height: 842,
  charWidth: 5.5,
  columns: {
    date: { x: 40, label: "Date" },
    narration: { x: 110, label: "Narration" },
    debit: { x: 330, label: "Withdrawal" },
    credit: { x: 410, label: "Deposit" },
    balance: { x: 490, label: "Balance" },
  },
  rowHeight: 15,
  wrapHeight: 11,
  wrapChars: 34,
} as const;

const width = (s: string) => s.length * SYNTHETIC_LAYOUT.charWidth;
export const headerRight = (col: keyof typeof SYNTHETIC_LAYOUT.columns) =>
  SYNTHETIC_LAYOUT.columns[col].x + width(SYNTHETIC_LAYOUT.columns[col].label);

export const syntheticProfile: LayoutProfile = defineLayoutProfile({
  id: "synthetic-bank-v1",
  documentType: "bank_statement",
  issuer: "Synthetic Bank",
  layoutVersion: 1,
  state: "trusted",
  identify: { anyText: ["Synthetic Bank Ltd"] },
  header: {
    account_number: { labels: ["Account No"] },
    ifsc: { labels: ["IFSC"] },
    period_from: { labels: ["Statement Period"], part: 0 },
    period_to: { labels: ["Statement Period"], part: 1 },
    opening_balance: { labels: ["Opening Balance"] },
    closing_balance: { labels: ["Closing Balance"], occurrence: "last" },
  },
  table: {
    columns: {
      date: { labels: ["Date"] },
      narration: { labels: ["Narration"] },
      debit: { labels: ["Withdrawal"] },
      credit: { labels: ["Deposit"] },
      balance: { labels: ["Balance"] },
    },
    headerRequires: ["date", "narration", "balance"],
    skip: [{ lineMatches: "^Page Total" }],
    end: [{ lineMatches: "^Closing Balance" }],
  },
});

const NARRATIONS = [
  "UPI/DR/412345678901/GROCER MART/YESB/grocer@okbank",
  "NEFT CR-ACME0000001-ACME PAYROLL SERVICES-SALARY",
  "ATM WDL MG ROAD",
  "IMPS/P2A/412398765432/RENT APRIL",
  "POS 4123XXXXXXXX1234 FUEL STATION",
  "UPI/CR/412311112222/REFUND",
  "ACH D- INSURANCE PREMIUM 88812",
  "INT.PD:01-04-2024 TO 30-04-2024",
];

export interface SyntheticOptions {
  rows?: number;
  rowsPerPage?: number;
  seed?: number;
  openingPaise?: number;
}

export interface SyntheticStatement {
  model: DocumentModel;
  known: KnownAnswer;
}

export class PageBuilder {
  private words: Element[] = [];
  private lines: { y: number; ids: string[] }[] = [];
  constructor(readonly number: number) {}

  /** items: [x, text, align]; align "right" puts the text's right edge at x. */
  line(y: number, items: Array<[number, string, ("left" | "right")?]>) {
    const ids: string[] = [];
    for (const [x, text, align] of items) {
      let cx = align === "right" ? x - width(text) : x;
      for (const w of text.split(" ").filter(Boolean)) {
        const id = `tmp${this.words.length}`;
        this.words.push({ id, kind: "word", text: w, x0: cx, x1: cx + width(w), y0: y, y1: y + 9, source: "text_layer" });
        ids.push(id);
        cx += width(w) + SYNTHETIC_LAYOUT.charWidth;
      }
    }
    this.lines.push({ y, ids });
  }

  /** Assign IDs the way the parser does: lines top to bottom, words left to right. */
  build(): Page {
    const elements: Element[] = [];
    const byTmp = new Map(this.words.map((w) => [w.id, w]));
    let wi = 0;
    this.lines.sort((a, b) => a.y - b.y).forEach((l, li) => {
      const words = l.ids.map((id) => byTmp.get(id)!).sort((a, b) => a.x0! - b.x0!);
      const children: string[] = [];
      for (const w of words) {
        const id = `p${this.number}-w${String(++wi).padStart(4, "0")}`;
        children.push(id);
        elements.push({ ...w, id });
      }
      elements.push({
        id: `p${this.number}-l${String(li + 1).padStart(3, "0")}`, kind: "line",
        text: words.map((w) => w.text).join(" "),
        x0: words[0]?.x0, x1: words[words.length - 1]?.x1, y0: l.y, y1: l.y + 9, children, source: "text_layer",
      });
    });
    return { number: this.number, width: SYNTHETIC_LAYOUT.width, height: SYNTHETIC_LAYOUT.height, text_layer: "trusted", elements };
  }
}

export function wrap(s: string, max: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const w of s.split(" ")) {
    if (cur && (cur + " " + w).length > max) { out.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}

const ddmmyyyy = (iso: string) => iso.split("-").reverse().join("/");

export function syntheticStatement(opts: SyntheticOptions = {}): SyntheticStatement {
  const { rows: n = 12, rowsPerPage = 8, seed = 1, openingPaise = 10_000_00 } = opts;
  let state = seed >>> 0 || 1;
  const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const C = SYNTHETIC_LAYOUT.columns;

  const rows: KnownAnswer["rows"] = [];
  let balance = openingPaise;
  for (let i = 0; i < n; i++) {
    const day = 1 + Math.floor((i * 29) / Math.max(n, 1));
    const date = `2024-04-${String(day).padStart(2, "0")}`;
    const narration = NARRATIONS[Math.floor(rand() * NARRATIONS.length)]!;
    const isCredit = narration.includes("CR") || rand() < 0.25;
    const amount = Math.round((50 + rand() * (isCredit ? 40_000 : 6_000)) * 100);
    const debit = isCredit ? null : Math.min(amount, Math.max(balance - 100, 100));
    const credit = isCredit ? amount : null;
    balance += (credit ?? 0) - (debit ?? 0);
    rows.push({ date, narration, debit, credit, balance });
  }
  const closing = balance;

  const pages: Page[] = [];
  let page = new PageBuilder(1);
  page.line(40, [[40, "Synthetic Bank Ltd"], [420, "Statement of Account"]]);
  page.line(70, [[40, "Account No: 000012345678"]]);
  page.line(85, [[40, "IFSC: SYNB0001234"]]);
  page.line(100, [[40, "Statement Period: 01/04/2024 to 30/04/2024"]]);
  page.line(115, [[40, "Opening Balance: " + formatPaise(openingPaise)]]);
  const header = (b: PageBuilder, y: number) =>
    b.line(y, Object.values(C).map((c) => [c.x, c.label] as [number, string]));
  header(page, 150);

  let y = 170;
  let onPage = 0;
  let pageDr = 0, pageCr = 0;
  const pageTotal = () => {
    page.line(y + 6, [[40, "Page Total"], [headerRight("debit"), formatPaise(pageDr), "right"], [headerRight("credit"), formatPaise(pageCr), "right"]]);
  };
  rows.forEach((r, i) => {
    if (onPage === rowsPerPage) {
      pageTotal();
      pages.push(page.build());
      page = new PageBuilder(pages.length + 1);
      page.line(40, [[40, "Synthetic Bank Ltd"], [480, `Page ${pages.length + 1}`]]);
      header(page, 70);
      y = 90; onPage = 0; pageDr = 0; pageCr = 0;
    }
    const parts = wrap(r.narration as string, SYNTHETIC_LAYOUT.wrapChars);
    const items: Array<[number, string, ("left" | "right")?]> = [[C.date.x, ddmmyyyy(r.date as string)], [C.narration.x, parts[0]!]];
    if (r.debit !== null) items.push([headerRight("debit"), formatPaise(r.debit as number), "right"]);
    if (r.credit !== null) items.push([headerRight("credit"), formatPaise(r.credit as number), "right"]);
    items.push([headerRight("balance"), formatPaise(r.balance as number), "right"]);
    page.line(y, items);
    for (const extra of parts.slice(1)) { y += SYNTHETIC_LAYOUT.wrapHeight; page.line(y, [[C.narration.x, extra]]); }
    y += SYNTHETIC_LAYOUT.rowHeight;
    pageDr += (r.debit as number | null) ?? 0;
    pageCr += (r.credit as number | null) ?? 0;
    onPage++;
    void i;
  });
  pageTotal();
  page.line(y + 25, [[40, "Closing Balance: " + formatPaise(closing)]]);
  page.line(y + 45, [[40, "This is a computer generated statement."]]);
  pages.push(page.build());

  const model: DocumentModel = { kind: "pdf", sha256: `synthetic-${seed}-${n}`, pages };
  const known: KnownAnswer = {
    id: `synthetic-${seed}-${n}`, file: "(generated)", issuer: "Synthetic Bank", fileKind: "pdf_text",
    documentType: "bank_statement",
    fields: {
      account_number: "000012345678", ifsc: "SYNB0001234", period_from: "2024-04-01", period_to: "2024-04-30",
      opening_balance: openingPaise, closing_balance: closing,
    },
    rows,
  };
  return { model, known };
}
