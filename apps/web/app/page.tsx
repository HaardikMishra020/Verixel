"use client";
import { useCallback, useEffect, useState } from "react";
import { api, AuthError } from "./lib/api";
import { STATUS, type Status } from "./lib/format";
import { SignInNotice } from "./session";

interface DocRow {
  id: string; status: string; decline_reason: string | null; original_name: string; kind: string;
  profile: string | null; created_at: string; summary: Record<Status, number> | null;
}

const STATE_LABEL: Record<string, string> = {
  received: "Queued", processing: "Reading…", in_review: "In review", approved: "Approved", declined: "Declined", failed: "Failed",
};

export default function DocumentsPage() {
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [sheetUrl, setSheetUrl] = useState("");

  const load = useCallback(async () => {
    try {
      setDocs(await api<DocRow[]>("/documents"));
      // Clear only this function's own message: an upload's error must stay until the next upload.
      setError((e) => (e?.startsWith("Could not reach the API") ? null : e));
    } catch (e) {
      if (e instanceof AuthError) setSignedOut(true);
      else setError(`Could not reach the API: ${(e as Error).message}`);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  // Poll while anything is still being read.
  useEffect(() => {
    if (!docs.some((d) => d.status === "received" || d.status === "processing")) return;
    const t = setTimeout(load, 1500);
    return () => clearTimeout(t);
  }, [docs, load]);

  async function upload(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    setError(null);
    for (const f of Array.from(list)) {
      const body = new FormData();
      body.append("file", f);
      try { await api("/files", { method: "POST", body }); }
      catch (e) { setError(`${f.name}: ${(e as Error).message}`); }
    }
    setBusy(false);
    load();
  }

  async function importSheet(e: React.FormEvent) {
    e.preventDefault();
    if (!sheetUrl.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api("/files/google-sheet", { method: "POST", body: JSON.stringify({ url: sheetUrl.trim() }), headers: { "content-type": "application/json" } });
      setSheetUrl("");
    } catch (err) { setError(`Google Sheet: ${(err as Error).message}`); }
    setBusy(false);
    load();
  }

  if (signedOut) return <main><SignInNotice /></main>;

  return (
    <main>
      <h1>Documents</h1>
      <label
        className={`drop ${over ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files); }}
      >
        {busy ? "Uploading…" : "Drop a statement here, or click to choose (PDF, Excel, Word)"}
        <input type="file" multiple hidden accept=".pdf,.png,.jpg,.jpeg,.xlsx,.xls,.docx" onChange={(e) => upload(e.target.files)} />
      </label>
      <form className="sheet-link" onSubmit={importSheet}>
        <input type="url" placeholder="or paste a Google Sheets link (shared as &quot;anyone with the link can view&quot;)"
               value={sheetUrl} onChange={(e) => setSheetUrl(e.target.value)} aria-label="Google Sheets link" />
        <button type="submit" disabled={busy || !sheetUrl.trim()}>Add sheet</button>
      </form>
      {error && <p className="error">{error}</p>}
      <table className="list">
        <thead><tr><th>File</th><th>State</th><th>Values</th><th>Layout</th><th>Uploaded</th></tr></thead>
        <tbody>
          {docs.map((d) => (
            <tr key={d.id}>
              <td>{d.status === "in_review" || d.status === "approved" ? <a href={`/documents/${d.id}`}>{d.original_name}</a> : d.original_name}</td>
              <td>
                <span className={`state state-${d.status}`}>{STATE_LABEL[d.status] ?? d.status}</span>
                {d.decline_reason && <div className="muted small">{d.decline_reason}</div>}
              </td>
              <td className="chips">
                {d.summary && (["check_failed", "needs_look", "verified", "cannot_check"] as Status[]).map((s) =>
                  d.summary![s] ? <span key={s} className={`chip ${STATUS[s].cls}`} title={STATUS[s].label}>{STATUS[s].icon} {d.summary![s]}</span> : null)}
              </td>
              <td className="muted small">{d.profile ?? "—"}</td>
              <td className="small">{new Date(d.created_at).toLocaleString("en-IN")}</td>
            </tr>
          ))}
          {docs.length === 0 && !error && <tr><td colSpan={5} className="muted">No documents yet.</td></tr>}
        </tbody>
      </table>
    </main>
  );
}
