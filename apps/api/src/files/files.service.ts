import { Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Db } from "../db/db";
import { Storage } from "../storage/storage";
import { PipelineQueue } from "../queue/pipeline-queue";

export interface FileRow {
  id: string;
  sha256: string;
  original_name: string;
  kind: string;
  size_bytes: string;
  duplicate_of: string | null;
  created_at: string;
}

export function sniffKind(buf: Buffer, name: string): string | null {
  const n = name.toLowerCase();
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (buf.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return "xls";
  if (buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return n.endsWith(".docx") ? "docx" : "xlsx";
  if (buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) || buf.subarray(0, 4).toString("latin1") === "\x89PNG") return "image";
  return null;
}

const MAX_SHEET_BYTES = 50 * 1024 * 1024;

/** The spreadsheet ID from a Google Sheets link, or null for anything else. */
export function googleSheetId(link: string): string | null {
  let u: URL;
  try { u = new URL(link.trim()); } catch { return null; }
  if (u.protocol !== "https:" || u.hostname !== "docs.google.com") return null;
  return /^\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})(?:\/|$)/.exec(u.pathname)?.[1] ?? null;
}

@Injectable()
export class FilesService {
  constructor(private readonly db: Db, private readonly storage: Storage, private readonly queue: PipelineQueue) {}

  /** Store the original unchanged with its hash. A duplicate upload is linked to the earlier one. */
  async upload(buf: Buffer, originalName: string, mimeType: string | undefined, uploadedBy: { id: string; email: string } | null,
               kindOverride?: "gsheet") {
    const sniffed = sniffKind(buf, originalName);
    const kind = sniffed && kindOverride && sniffed === "xlsx" ? kindOverride : sniffed;
    if (!kind) return { error: "unsupported file type" as const };
    const sha256 = createHash("sha256").update(buf).digest("hex");
    const [earlier] = await this.db.query<{ id: string; storage_key: string }>(
      `select id, storage_key from files where sha256 = $1 and purged_at is null
       order by (duplicate_of is null) desc, created_at limit 1`, [sha256]);
    const storageKey = earlier?.storage_key ?? `originals/${sha256.slice(0, 2)}/${sha256}`;
    if (!earlier) await this.storage.put(storageKey, buf, mimeType);
    const [row] = await this.db.query<FileRow>(
      `insert into files (sha256, original_name, kind, mime_type, size_bytes, storage_key, duplicate_of, uploaded_by, uploaded_by_user)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       returning id, sha256, original_name, kind, size_bytes, duplicate_of, created_at`,
      [sha256, originalName, kind, mimeType ?? null, buf.length, storageKey, earlier?.id ?? null, uploadedBy?.email ?? null, uploadedBy?.id ?? null]);
    // Every upload becomes one logical document and goes to the pipeline.
    const [doc] = await this.db.query<{ id: string }>("insert into documents (file_id) values ($1) returning id", [row.id]);
    await this.queue.enqueue(doc.id);
    return { file: { ...row, document_id: doc.id } };
  }

  /**
   * A Google Sheet shared by link ("anyone with the link can view"): fetched as its .xlsx export and
   * stored like an upload (kind gsheet). Only docs.google.com spreadsheet links are fetched, so the
   * server never requests an address a user typed. Private sheets need Google credentials, which
   * are not set up: those are refused with what to do instead.
   */
  async importGoogleSheet(link: string, uploadedBy: { id: string; email: string } | null, fetchFn: typeof fetch = fetch) {
    const id = googleSheetId(link);
    if (!id) return { error: "not a Google Sheets link (https://docs.google.com/spreadsheets/d/…)" as const, status: 400 };
    const r = await fetchFn(`https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`, {
      redirect: "follow", signal: AbortSignal.timeout(30_000),
    });
    const buf = Buffer.from(await r.arrayBuffer());
    const isXlsx = buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    if (!r.ok || !isXlsx) {
      return { error: "the sheet could not be fetched: share it as \"anyone with the link can view\", or download it as .xlsx and upload that" as const, status: 422 };
    }
    if (buf.length > MAX_SHEET_BYTES) return { error: "the sheet is larger than 50 MB" as const, status: 413 };
    const title = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(r.headers.get("content-disposition") ?? "")?.[1];
    const name = title ? decodeURIComponent(title) : `Google Sheet ${id.slice(0, 8)}.xlsx`;
    return this.upload(buf, name.endsWith(".xlsx") ? name : `${name}.xlsx`,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", uploadedBy, "gsheet");
  }

  list(limit = 100) {
    return this.db.query<FileRow>(
      `select id, sha256, original_name, kind, size_bytes, duplicate_of, created_at
       from files order by created_at desc limit $1`, [limit]);
  }
}
