import type { DocumentModel } from "@verixel/core";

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
  const r = await fetch(`${url}/document-model`, { method: "POST", body: form });
  if (r.status === 423) throw new PasswordRequiredError("password required");
  if (!r.ok) throw new Error(`parser ${r.status}: ${await r.text()}`);
  return (await r.json()) as DocumentModel;
}
