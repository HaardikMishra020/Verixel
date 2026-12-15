"use client";
import { useEffect, useState } from "react";
import { api, postJson } from "../../lib/api";
import { display, label, STATUS, type Status } from "../../lib/format";

interface Mapping {
  issuer: string; identifyText?: string;
  columns: Record<string, string>; header?: Record<string, string>;
  skipLinesStarting?: string[]; endLinesStarting?: string[];
}
interface Known { kind: "column" | "field"; field: string; label: string; state: string; layouts: number }
interface LayoutInfo {
  profile: { id: string; state: string; source: string } | null;
  mapping: Mapping | null; firstLines: string[]; columns: string[]; fields: string[];
  known: Known[];
}
interface Preview {
  outcome: string; reason?: string; rows?: number; summary?: Record<Status, number>; headerFound?: boolean;
  fields?: Record<string, unknown>; sample?: Record<string, unknown>[]; notes?: string[];
  failures?: { check: string; message: string; values: string[] }[];
}

const COLUMN_HELP: Record<string, string> = {
  amount: "one column for both directions (with Dr/Cr or a sign)",
  type: "a column that says DR or CR, next to a single amount column",
};

/**
 * Map the layout on the page: pick header words on the page, assign each to a column or header
 * field, preview what the mapping reads and how the checks come out, then save and re-read.
 */
export function MapPanel({ docId, picked, onClearPicked, onSaved, onClose }: {
  docId: string;
  picked: string;
  onClearPicked: () => void;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [info, setInfo] = useState<LayoutInfo | null>(null);
  const [m, setM] = useState<Mapping>({ issuer: "", columns: {}, header: {} });
  const [skip, setSkip] = useState("");
  const [end, setEnd] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<LayoutInfo>(`/documents/${docId}/layout`).then((i) => {
      setInfo(i);
      // A new layout starts from the labels other layouts taught us, where they occur on this page.
      const fromKnown = (kind: Known["kind"]) =>
        Object.fromEntries(i.known.filter((k) => k.kind === kind).map((k) => [k.field, k.label]));
      const base = i.mapping ??
        { issuer: "", identifyText: i.firstLines[0] ?? "", columns: fromKnown("column"), header: fromKnown("field") };
      setM({ ...base, header: base.header ?? {} });
      setSkip((base.skipLinesStarting ?? ["Page Total"]).join(", "));
      setEnd((base.endLinesStarting ?? []).join(", "));
    }).catch((e) => setErr((e as Error).message));
  }, [docId]);

  const full = (): Mapping => ({
    ...m,
    skipLinesStarting: skip.split(",").map((s) => s.trim()).filter(Boolean),
    endLinesStarting: end.split(",").map((s) => s.trim()).filter(Boolean),
  });
  const setColumn = (k: string, v: string) => { setM({ ...m, columns: { ...m.columns, [k]: v } }); setPreview(null); };
  const setField = (k: string, v: string) => { setM({ ...m, header: { ...m.header, [k]: v } }); setPreview(null); };
  const take = (fn: (v: string) => void) => () => { if (picked) { fn(picked); onClearPicked(); } };

  async function run(save: boolean) {
    setBusy(true); setErr(null);
    try {
      if (save) {
        await postJson(`/documents/${docId}/layout`, full());
        onSaved();
      } else {
        setPreview(await postJson<Preview>(`/documents/${docId}/layout/preview`, full()));
      }
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }

  if (!info) return <div className="data">{err ? <p className="error">{err}</p> : "Loading…"}</div>;

  return (
    <div className="data mapper">
      <div className="row" style={{ display: "flex", alignItems: "center", gap: ".5rem" }}>
        <h3 style={{ margin: ".5rem 0" }}>Map the layout</h3>
        <span className="muted small">{info.profile ? `now read with ${info.profile.id} (${info.profile.state})` : "no layout profile yet"}</span>
        <span className="spacer" />
        <button className="link" onClick={onClose}>Back to review</button>
      </div>
      <p className="muted small">
        Click words on the page to pick a label, then press ← next to the column or field it names. The mapping is
        saved as a new <strong>candidate</strong> layout for this bank: values it reads stay at “Needs a look” until
        documents read with it are approved.
      </p>
      {!info.mapping && info.known.length > 0 && (
        <p className="known-note small">
          Filled in from labels learned on other layouts:{" "}
          {info.known.map((k, n) => (
            <span key={`${k.kind}:${k.field}`}>{n > 0 && " · "}“{k.label}” → {label(k.field)}{" "}
              <span className="muted">({k.state}, {k.layouts} layout{k.layouts === 1 ? "" : "s"})</span></span>
          ))}. Check them with Preview before saving.
        </p>
      )}
      <div className="picked-bar">
        Picked: {picked ? <strong>“{picked}”</strong> : <span className="muted">nothing (click words on the page)</span>}
        {picked && <> · <button className="link" onClick={onClearPicked}>clear</button></>}
      </div>

      <div className="grid">
        <span>Bank</span><input value={m.issuer} onChange={(e) => setM({ ...m, issuer: e.target.value })} placeholder="e.g. Example Bank" />
        <button className="btn" disabled={!picked} onClick={take((v) => setM({ ...m, issuer: v }))}>←</button>
        <span>Text naming it</span><input value={m.identifyText ?? ""} onChange={(e) => setM({ ...m, identifyText: e.target.value })} />
        <button className="btn" disabled={!picked} onClick={take((v) => setM({ ...m, identifyText: v }))}>←</button>
      </div>

      <h3>Table columns <span className="muted small">header label as printed</span></h3>
      <div className="grid">
        {info.columns.map((c) => (
          <Row key={c} name={label(c)} help={COLUMN_HELP[c]} value={m.columns[c] ?? ""} onChange={(v) => setColumn(c, v)}
               canTake={!!picked} onTake={take((v) => setColumn(c, v))} />
        ))}
      </div>

      <h3>Statement fields <span className="muted small">label before the value</span></h3>
      <div className="grid">
        {info.fields.map((f) => (
          <Row key={f} name={label(f)} value={m.header?.[f] ?? ""} onChange={(v) => setField(f, v)}
               canTake={!!picked} onTake={take((v) => setField(f, v))} />
        ))}
      </div>

      <h3>Lines</h3>
      <div className="grid">
        <span>Skip lines starting</span><input value={skip} onChange={(e) => { setSkip(e.target.value); setPreview(null); }} placeholder="Page Total, Carried Forward" /><span />
        <span>Table ends at</span><input value={end} onChange={(e) => { setEnd(e.target.value); setPreview(null); }} placeholder="Closing Balance" /><span />
      </div>

      {err && <p className="error">{err}</p>}
      <div style={{ display: "flex", gap: ".5rem" }}>
        <button className="btn" disabled={busy} onClick={() => run(false)}>Preview on this document</button>
        <button className="btn primary" disabled={busy || !preview?.headerFound} onClick={() => run(true)}
                title={preview?.headerFound ? "" : "preview first"}>Save layout and re-read</button>
      </div>

      {preview && (
        <div className="preview">
          {preview.outcome !== "read" ? <p className="error">{preview.reason}</p> : !preview.headerFound ? (
            <p className="error">The table header was not found with these labels. Check each column label against the page.</p>
          ) : (
            <>
              <p>
                Reads <strong>{preview.rows}</strong> rows ·{" "}
                {(["check_failed", "needs_look", "verified", "cannot_check"] as Status[]).map((s) =>
                  <span key={s} className={`chip ${STATUS[s].cls}`} style={{ marginRight: ".25rem" }}>{STATUS[s].icon} {preview.summary?.[s] ?? 0}</span>)}
              </p>
              {!!preview.failures?.length && (
                <ul className="error small">
                  {preview.failures.map((f, i) => <li key={i}>{label(f.check)}: {f.message} <span className="muted">({f.values.join(", ")})</span></li>)}
                </ul>
              )}
              <p className="muted small">
                A new layout is a candidate, so nothing reads as Verified yet; what matters here is that no check fails.
              </p>
              <table>
                <tbody>
                  {Object.entries(preview.fields ?? {}).filter(([, v]) => v !== null).map(([k, v]) => (
                    <tr key={k}><th>{label(k)}</th><td>{display(k, v)}</td></tr>
                  ))}
                </tbody>
              </table>
              <table style={{ marginTop: ".5rem" }}>
                <thead><tr>{Object.keys(preview.sample?.[0] ?? {}).map((k) => <th key={k}>{label(k)}</th>)}</tr></thead>
                <tbody>
                  {preview.sample?.map((r, i) => <tr key={i}>{Object.entries(r).map(([k, v]) => <td key={k}>{display(k, v)}</td>)}</tr>)}
                </tbody>
              </table>
              {!!preview.notes?.length && <details><summary className="small">{preview.notes.length} notes</summary>
                <ul className="small">{preview.notes.map((n, i) => <li key={i}>{n}</li>)}</ul></details>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Row({ name, help, value, onChange, canTake, onTake }: {
  name: string; help?: string; value: string; onChange: (v: string) => void; canTake: boolean; onTake: () => void;
}) {
  return (
    <>
      <span title={help}>{name}{help && <span className="muted"> ⓘ</span>}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="—" />
      <button className="btn" disabled={!canTake} onClick={onTake} title="use the picked words">←</button>
    </>
  );
}
