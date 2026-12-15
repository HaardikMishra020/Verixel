import type { DocumentModel } from "@verixel/core";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

export class PasswordRequiredError extends Error {}

export interface ParseOptions {
  /** OCR engine for this file (rapidocr, paddleocr, off); the parser's OCR_ENGINE when absent. */
  ocrEngine?: string | null;
  /** Read a PDF as if scanned, ignoring its text layer (test-set comparisons of OCR engines). */
  asPicture?: boolean;
}

/** Ask the parser service for the document model of a file. */
export async function fetchDocumentModel(bytes: Uint8Array, filename: string, password?: string, opts: ParseOptions = {}): Promise<DocumentModel> {
  const url = process.env.PARSER_URL ?? "http://localhost:8000";
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)]), filename);
  if (password) form.append("password", password);
  if (opts.ocrEngine) form.append("ocr_engine", opts.ocrEngine);
  if (opts.asPicture) form.append("as_picture", "true");
  const r = await post(`${url}/document-model`, form);
  if (r.status === 423) throw new PasswordRequiredError("password required");
  if (r.status < 200 || r.status >= 300) throw new Error(`parser ${r.status}: ${r.body}`);
  return JSON.parse(r.body) as DocumentModel;
}

/**
 * POST a form without fetch: Node's fetch gives up when the reply has not started after 5 minutes,
 * and OCR of a long scan on a CPU (PaddleOCR: about a minute a page) takes longer. The limit here is
 * PARSER_TIMEOUT_MS, 30 minutes by default.
 */
async function post(url: string, form: FormData): Promise<{ status: number; body: string }> {
  const encoded = new Response(form); // multipart body and its boundary, as fetch would send them
  const body = Buffer.from(await encoded.arrayBuffer());
  const timeout = Number(process.env.PARSER_TIMEOUT_MS ?? 30 * 60_000);
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(u, {
      method: "POST",
      headers: { "content-type": encoded.headers.get("content-type")!, "content-length": body.length },
      timeout,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error(`parser did not answer within ${Math.round(timeout / 1000)} s`)));
    req.on("error", reject);
    req.end(body);
  });
}
