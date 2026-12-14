import type { DocumentModel } from "../model.js";
import { SYNTHETIC_LAYOUT } from "./synthetic.js";

/**
 * Write a synthetic document model as a real text-layer PDF, so it can go through the parser
 * service end to end. Courier at this size is exactly SYNTHETIC_LAYOUT.charWidth per character,
 * so word positions survive the round trip.
 */
export function syntheticPdf(model: DocumentModel): Uint8Array {
  const size = SYNTHETIC_LAYOUT.charWidth / 0.6;
  const objs: string[] = [];
  const add = (body: string) => { objs.push(body); return objs.length; };
  const catalog = add("");
  const pagesObj = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>");
  const pageIds: number[] = [];
  for (const page of model.pages) {
    const h = page.height ?? SYNTHETIC_LAYOUT.height;
    const ops = ["BT", `/F1 ${size.toFixed(4)} Tf`];
    for (const w of page.elements.filter((e) => e.kind === "word")) {
      const text = w.text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
      ops.push(`1 0 0 1 ${w.x0!.toFixed(2)} ${(h - w.y0! - size * 0.8).toFixed(2)} Tm (${text}) Tj`);
    }
    ops.push("ET");
    const stream = ops.join("\n");
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${page.width ?? SYNTHETIC_LAYOUT.width} ${h}] ` +
      `/Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out); // ASCII only: synthetic text has no other characters
}
