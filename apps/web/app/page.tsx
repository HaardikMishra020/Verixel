"use client";
import { useCallback, useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

interface FileRow {
  id: string; sha256: string; original_name: string; kind: string;
  size_bytes: string; duplicate_of: string | null; created_at: string;
}

export default function FilesPage() {
  const [files, setFiles] = useState<FileRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`${API}/files`);
      if (!r.ok) throw new Error(`API ${r.status}`);
      setFiles(await r.json());
      setError(null);
    } catch (e) {
      setError(`Could not reach the API at ${API}: ${(e as Error).message}`);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function upload(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    for (const f of Array.from(list)) {
      const body = new FormData();
      body.append("file", f);
      const r = await fetch(`${API}/files`, { method: "POST", body });
      if (!r.ok) setError(`${f.name}: ${(await r.json().catch(() => ({}))).message ?? r.status}`);
    }
    setBusy(false);
    load();
  }

  return (
    <>
      <h1>Files</h1>
      <label
        className={`drop ${over ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files); }}
        style={{ display: "block", cursor: "pointer" }}
      >
        {busy ? "Uploading…" : "Drop a statement here, or click to choose (PDF, image, Excel, Word)"}
        <input type="file" multiple hidden accept=".pdf,.png,.jpg,.jpeg,.xlsx,.xls,.docx" onChange={(e) => upload(e.target.files)} />
      </label>
      {error && <p className="error">{error}</p>}
      <table>
        <thead><tr><th>Name</th><th>Kind</th><th>Size</th><th>SHA-256</th><th>Uploaded</th></tr></thead>
        <tbody>
          {files.map((f) => (
            <tr key={f.id}>
              <td>{f.original_name}{f.duplicate_of && <> · <em>duplicate</em></>}</td>
              <td>{f.kind}</td>
              <td>{(Number(f.size_bytes) / 1024).toFixed(0)} KB</td>
              <td><code>{f.sha256.slice(0, 12)}…</code></td>
              <td>{new Date(f.created_at).toLocaleString("en-IN")}</td>
            </tr>
          ))}
          {files.length === 0 && !error && <tr><td colSpan={5}>No files yet.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
