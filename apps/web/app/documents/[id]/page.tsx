"use client";
import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, AuthError, postJson } from "../../lib/api";
import { display, label, MONEY, registerTypes, STATUS, TEXT, type Status } from "../../lib/format";
import { SignInNotice } from "../../session";
import { MapPanel } from "./MapPanel";
import { RulePanel } from "./RulePanel";
import { PdfPane, type PageBox, type Word } from "./PdfPane";
import { SheetPane } from "./SheetPane";

interface Value {
  value_ref: string; value_version: number; raw_text: string | null; value: unknown; grounding: string[];
  status: Status; status_reason: string | null; read_by: string;
  box: { page: number; x0: number; y0: number; x1: number; y1: number } | null;
}
interface View {
  document: {
    id: string; status: string; original_name: string; kind: string; profile: string | null; profile_state: string | null;
    decline_reason: string | null; notes: string[]; summary: Record<Status, number> | null; purged_at?: string | null;
  };
  definition: { name: string; fields: string[]; columns: string[]; types?: Record<string, string> };
  pages: { number: number; width: number | null; height: number | null }[];
  fields: Record<string, Value>;
  rows: Record<string, Value>[];
  corrections: { value_ref: string | null; method: string; from_value: { raw?: string | null; profile?: string } | null;
                 to_value: { raw?: string | null; issuer?: string } | null; reason: string | null; corrected_by: string; created_at: string }[];
  approval: { approved_by: string; created_at: string; accepted_failures: { value_ref: string; reason: string }[] } | null;
  repairs: Repair[];
}
interface Repair {
  id: string; kind: "swapped_dr_cr" | "misread_digit" | "missed_row"; explanation: string; fixes: string[];
  changes: { ref: string; before: { raw: string | null }; after: { raw: string | null } }[];
  insertRow?: { at: number; row: Record<string, { raw?: string }>; page: number };
}
const REPAIR_TITLE: Record<Repair["kind"], string> = {
  swapped_dr_cr: "Debit and credit swapped", misread_digit: "A digit misread", missed_row: "A row was missed",
};

const ORDER: Status[] = ["check_failed", "needs_look", "verified", "cannot_check"];

export default function Review({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [view, setView] = useState<View | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [reporting, setReporting] = useState(false);
  /** Map mode: the page's words become clickable; picked words build a label. */
  const [mapping, setMapping] = useState(false);
  const [ruling, setRuling] = useState(false);
  const [words, setWords] = useState<Word[] | null>(null);
  const [picked, setPicked] = useState<Word[]>([]);

  const load = useCallback(async () => {
    try { const v = await api<View>(`/documents/${id}`); registerTypes(v.definition.types); setView(v); }
    catch (e) { if (e instanceof AuthError) setSignedOut(true); else setError((e as Error).message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  // While a re-read is queued or running, poll until the document is back in review.
  const busy = view && ["received", "processing"].includes(view.document.status);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(load, 1500);
    return () => clearInterval(t);
  }, [busy, load]);

  useEffect(() => {
    if (!mapping || words || !view) return;
    (async () => {
      const out: Word[] = [];
      for (const p of view.pages) {
        const els = await api<(Word & { kind: string })[]>(`/documents/${id}/pages/${p.number}/elements`);
        out.push(...els.filter((e) => e.kind === "word" && e.x0 !== null).map((e) => ({ ...e, page: p.number })));
      }
      setWords(out);
    })().catch((e) => setError((e as Error).message));
  }, [mapping, words, view, id]);

  const all = useMemo(() => {
    if (!view) return [] as Value[];
    return [...view.definition.fields.map((f) => view.fields[f]).filter(Boolean),
            ...view.rows.flatMap((r) => view.definition.columns.map((c) => r[c]).filter(Boolean))] as Value[];
  }, [view]);
  const byRef = useMemo(() => new Map(all.map((v) => [v.value_ref, v])), [all]);
  /**
   * Worst first: Check failed, then Needs a look. Within each, table values come before header
   * fields: the balance chain pins the row where a misread is, while a failed total only says
   * that something on the page is off.
   */
  const queue = useMemo(() => {
    const rows = all.filter((v) => v.value_ref.startsWith("row:"));
    const fields = all.filter((v) => v.value_ref.startsWith("field:"));
    return ["check_failed", "needs_look"].flatMap((s) =>
      [...rows, ...fields].filter((v) => v.status === s).map((v) => v.value_ref));
  }, [all]);
  const locked = view?.document.status === "approved";

  const step = useCallback((dir: 1 | -1) => {
    if (!queue.length) return;
    const i = selected ? queue.indexOf(selected) : -1;
    setSelected(queue[(i + dir + queue.length) % queue.length]!);
    setEditing(false);
  }, [queue, selected]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea") || mapping || reporting) return;
      if (e.key === "j" || e.key === "n") { e.preventDefault(); step(1); }
      else if (e.key === "k" || e.key === "p") { e.preventDefault(); step(-1); }
      else if ((e.key === "e" || e.key === "Enter") && selected && !locked) { e.preventDefault(); setEditing(true); }
      else if (e.key === "Escape") setEditing(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, selected, locked, mapping, reporting]);

  if (signedOut) return <main><SignInNotice /></main>;
  if (error) return <main><p className="error">{error}</p></main>;
  if (!view) return <main className="muted">Loading…</main>;

  const d = view.document;
  const boxes: PageBox[] = all.filter((v) => v.box).map((v) => ({ ref: v.value_ref, status: v.status, ...v.box! }));
  const cellStatus = new Map(all.flatMap((v) => v.grounding.map((g) => [g, { ref: v.value_ref, status: v.status }] as const)));
  const sel = selected ? byRef.get(selected) : undefined;
  const failedRefs = all.filter((v) => v.status === "check_failed").map((v) => v.value_ref);
  // Picked words read left to right, top to bottom, as one label.
  const pickedText = [...picked].sort((a, b) => a.page - b.page || Math.round(a.y0 - b.y0) || a.x0 - b.x0).map((w) => w.text).join(" ");
  const togglePick = (w: Word) =>
    setPicked((ps) => (ps.some((p) => p.id === w.id) ? ps.filter((p) => p.id !== w.id) : [...ps, w]));

  async function onSaved(changed: { ref: string; from: string; to: string }[]) {
    await load();
    const better = changed.filter((c) => c.to === "verified").length;
    setToast(changed.length ? `${changed.length} value${changed.length > 1 ? "s" : ""} changed status${better ? ` · ${better} now Verified` : ""}` : "Saved; no statuses changed");
    setTimeout(() => setToast(null), 4000);
    setEditing(false);
  }

  return (
    <div className="review">
      <div className="bar">
        <a href="/" className="muted">← Documents</a>
        <strong className="fname">{d.original_name}</strong>
        <span className={`state state-${d.status}`}>{label(d.status)}</span>
        <span className="muted small">{d.profile ? `${d.profile} (${d.profile_state})` : "no layout profile"}</span>
        <span className="spacer" />
        <span className="chips">
          {ORDER.map((s) => (
            <span key={s} className={`chip ${STATUS[s].cls}`} title={STATUS[s].label}>{STATUS[s].icon} {STATUS[s].label} {d.summary?.[s] ?? 0}</span>
          ))}
        </span>
        <span className="muted small kbd-hint" title="j / n: next to look at · k / p: previous · e: edit · Esc: close">j k e</span>
        <button className="btn" onClick={() => setReporting(true)} title="tell us what went wrong here">Report a problem</button>
        {!locked && !mapping && (
          <button className="btn" onClick={() => { setMapping(true); setRuling(false); setSelected(null); }}
                  title="the columns or fields were read wrongly: name them on the page">Map layout</button>
        )}
        {!locked && !mapping && !ruling && d.profile && (
          <button className="btn" onClick={() => setRuling(true)}
                  title="rows of this layout are taken wrongly: say what to change, as a rule">Add a rule</button>
        )}
        {locked ? (
          <>
            <a className="btn" href={`/api/documents/${id}/export.xlsx`}>Excel</a>
            <a className="btn" href={`/api/documents/${id}/export.csv`}>CSV</a>
          </>
        ) : (
          <button className="btn primary" onClick={() => setApproving(true)} disabled={d.status !== "in_review"}>Approve</button>
        )}
      </div>
      {d.decline_reason && <div className="notice">{d.decline_reason}</div>}
      {locked && view.approval && (
        <div className="notice ok">Approved by {view.approval.approved_by} on {new Date(view.approval.created_at).toLocaleString("en-IN")}. Values are locked.</div>
      )}
      {toast && <div className="toast">{toast}</div>}
      {busy && <div className="notice">Reading the document again…</div>}

      <div className="panes">
        {d.purged_at
          ? <div className="pane notice">The original was deleted on {String(d.purged_at).slice(0, 10)} under the upload
              retention setting. Its values and review history are kept, and it can still be exported.</div>
          : d.kind === "pdf" || d.kind === "image"
          ? <PdfPane url={`/api/documents/${id}/file`} image={d.kind === "image"} pages={view.pages} boxes={boxes} selected={selected}
                     onSelect={(r) => { setSelected(r); setEditing(false); }}
                     words={mapping ? words ?? [] : undefined} pickedWords={new Set(picked.map((w) => w.id))} onPickWord={togglePick} />
          : <SheetPane docId={id} pages={view.pages} cellStatus={cellStatus}
                       selectedCells={new Set(mapping ? picked.map((w) => w.id) : sel?.grounding ?? [])}
                       onSelectCell={(r) => { setSelected(r); setEditing(false); }}
                       onPickCell={mapping ? (c) => togglePick({ id: c.id, text: c.text, page: 0, x0: 0, y0: 0, x1: 0, y1: 0 }) : undefined} />}

        {mapping ? (
          <MapPanel docId={id} picked={pickedText} onClearPicked={() => setPicked([])}
                    onClose={() => { setMapping(false); setPicked([]); }}
                    onSaved={() => { setMapping(false); setPicked([]); setToast("Layout saved; reading the document again"); setTimeout(() => setToast(null), 4000); load(); }} />
        ) : ruling ? (
          <RulePanel docId={id} columns={view.definition.columns}
                     suggestion={sel?.value_ref.startsWith("row:") ? view.rows[Number(sel.value_ref.split(":")[1])]?.[view.definition.columns.find((c) => TEXT.has(c)) ?? "narration"]?.raw_text ?? undefined : undefined}
                     onClose={() => setRuling(false)}
                     onSaved={(msg) => { setRuling(false); setToast(msg); setTimeout(() => setToast(null), 4000); load(); }} />
        ) : (
        <div className="data">
          {!locked && view.repairs.length > 0 && (
            <RepairList docId={id} repairs={view.repairs} onDone={(msg, changed) => {
              setToast(msg); setTimeout(() => setToast(null), 4000);
              if (changed) onSaved(changed); else load();
            }} onShow={(ref) => { setSelected(ref); setEditing(false); }} />
          )}
          <h3>{view.definition.name === "gst_invoice" ? "Invoice" : view.definition.name === "bank_statement" ? "Statement" : label(view.definition.name)}</h3>
          <table className="fields">
            <tbody>
              {view.definition.fields.map((f) => {
                const v = view.fields[f];
                return (
                  <tr key={f}>
                    <th>{label(f)}</th>
                    {v ? <ValueCell v={v} name={f} selected={selected === v.value_ref} onClick={() => { setSelected(v.value_ref); setEditing(false); }} /> : <td />}
                  </tr>
                );
              })}
            </tbody>
          </table>

          <h3>Transactions <span className="muted small">{view.rows.length} rows</span></h3>
          <div className="txwrap">
            <table className="tx">
              <thead><tr><th>#</th>{view.definition.columns.map((c) => <th key={c} className={MONEY.has(c) ? "num" : ""}>{label(c)}</th>)}</tr></thead>
              <tbody>
                {view.rows.map((r, i) => (
                  <tr key={i}>
                    <td className="muted">{i + 1}</td>
                    {view.definition.columns.map((c) => {
                      const v = r[c];
                      return v
                        ? <ValueCell key={c} v={v} name={c} selected={selected === v.value_ref} onClick={() => { setSelected(v.value_ref); setEditing(false); }} />
                        : <td key={c} />;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {view.corrections.length > 0 && (
            <details className="history">
              <summary>{view.corrections.length} correction{view.corrections.length > 1 ? "s" : ""}</summary>
              <ul>
                {view.corrections.map((c, i) => (
                  c.method === "map"
                    ? <li key={i}>Layout mapped{c.to_value?.issuer ? ` for ${c.to_value.issuer}` : ""}{c.from_value?.profile ? ` (was ${c.from_value.profile})` : ""} by {c.corrected_by}</li>
                    : <li key={i}><code>{c.value_ref}</code>: “{c.from_value?.raw ?? ""}” → “{c.to_value?.raw ?? ""}” by {c.corrected_by}{c.reason ? ` (${c.reason})` : ""}</li>
                ))}
              </ul>
            </details>
          )}
          {d.notes?.length > 0 && (
            <details className="history"><summary>{d.notes.length} reader note{d.notes.length > 1 ? "s" : ""}</summary>
              <ul>{d.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
            </details>
          )}
        </div>
        )}
      </div>

      {sel && !mapping && (
        <Inspector key={sel.value_ref + sel.value_version} v={sel} docId={id} editing={editing && !locked} locked={locked}
                   onEdit={() => setEditing(true)} onClose={() => { setSelected(null); setEditing(false); }} onSaved={onSaved} />
      )}
      {reporting && <ReportDialog docId={id} context={{ selected, page: sel?.box?.page ?? null, status: d.status, profile: d.profile, mapping }}
                                  onClose={() => setReporting(false)}
                                  onDone={() => { setReporting(false); setToast("Thanks: the problem was reported"); setTimeout(() => setToast(null), 4000); }} />}
      {approving && <ApproveDialog docId={id} failed={failedRefs} onClose={() => setApproving(false)} onDone={() => { setApproving(false); load(); }} />}
    </div>
  );
}

function ValueCell({ v, name, selected, onClick }: { v: Value; name: string; selected: boolean; onClick: () => void }) {
  const st = STATUS[v.status];
  const empty = (v.value === null || v.value === "") && !v.raw_text && v.status === "cannot_check";
  const cls = ["v", st.cls, selected && "sel", MONEY.has(name) && "num", TEXT.has(name) && "wrap", empty && "empty"].filter(Boolean).join(" ");
  return (
    <td data-ref={v.value_ref} className={cls} onClick={onClick} title={v.status_reason ?? st.label}>
      <span className="ic" aria-label={st.label}>{st.icon}</span>
      {display(name, v.value) || (v.raw_text ? <em className="muted">{v.raw_text}</em> : "")}
    </td>
  );
}

function Inspector({ v, docId, editing, locked, onEdit, onClose, onSaved }: {
  v: Value; docId: string; editing: boolean; locked: boolean;
  onEdit: () => void; onClose: () => void; onSaved: (changed: { ref: string; from: string; to: string }[]) => void;
}) {
  const [raw, setRaw] = useState(v.raw_text ?? "");
  const [notOnPage, setNotOnPage] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (editing) input.current?.select(); }, [editing]);
  const st = STATUS[v.status];
  const name = v.value_ref.split(":").pop()!;

  async function save() {
    setSaving(true); setErr(null);
    try {
      const r = await postJson<{ changed: { ref: string; from: string; to: string }[] }>(`/documents/${docId}/corrections`,
        { value_ref: v.value_ref, raw, not_on_page: notOnPage, reason: reason || undefined });
      onSaved(r.changed);
    } catch (e) {
      setErr((e as Error).message);
    } finally { setSaving(false); }
  }

  return (
    <div className="inspector">
      <div className="row">
        <span className={`chip ${st.cls}`}>{st.icon} {st.label}</span>
        <code>{v.value_ref}</code>
        <span className="muted small">read by {v.read_by}{v.value_version > 1 ? ` · version ${v.value_version}` : ""}</span>
        <span className="spacer" />
        <button className="link" onClick={onClose}>Close (Esc)</button>
      </div>
      <div className="why">{v.status_reason}</div>
      {!editing ? (
        <div className="row">
          <span>Page text: <strong>{v.raw_text ?? "(empty)"}</strong>{v.value !== null && v.raw_text ? <> · read as <strong>{display(name, v.value)}</strong></> : null}</span>
          <span className="spacer" />
          {!locked && <button className="btn" onClick={onEdit}>Edit (e)</button>}
        </div>
      ) : (
        <form className="edit" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <label>Right value, as written on the page
            <input ref={input} value={raw} onChange={(e) => setRaw(e.target.value)} placeholder="empty clears the value" />
          </label>
          <label className="check"><input type="checkbox" checked={notOnPage} onChange={(e) => setNotOnPage(e.target.checked)} /> Not on the page</label>
          {notOnPage && <label>Reason<input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. the scan cuts off this digit" /></label>}
          {err && <div className="error">{err}</div>}
          <div className="row"><button className="btn primary" disabled={saving}>{saving ? "Saving…" : "Save and re-check"}</button></div>
        </form>
      )}
    </div>
  );
}

function ApproveDialog({ docId, failed, onClose, onDone }: { docId: string; failed: string[]; onClose: () => void; onDone: () => void }) {
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  async function approve() {
    setErr(null);
    try {
      await postJson(`/documents/${docId}/approve`, { accepted: failed.map((r) => ({ value_ref: r, reason: reasons[r] ?? "" })) });
      onDone();
    } catch (e) { setErr((e as Error).message); }
  }
  return (
    <div className="modal" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h3>Approve this document?</h3>
        <p className="muted">Approving locks every value, records who approved it and what read it, and releases the export.</p>
        {failed.length > 0 && (
          <>
            <p><strong>{failed.length} value{failed.length > 1 ? "s" : ""} still fail a check.</strong> Fix them, or accept each with a reason.</p>
            {failed.map((r) => (
              <label key={r} className="acc"><code>{r}</code>
                <input value={reasons[r] ?? ""} onChange={(e) => setReasons({ ...reasons, [r]: e.target.value })} placeholder="why this is right as it stands" />
              </label>
            ))}
          </>
        )}
        {err && <div className="error">{err}</div>}
        <div className="row"><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={approve}>Approve</button></div>
      </div>
    </div>
  );
}

function ReportDialog({ docId, context, onClose, onDone }: {
  docId: string; context: { selected: string | null; page: number | null } & Record<string, unknown>; onClose: () => void; onDone: () => void;
}) {
  const [message, setMessage] = useState("");
  const [err, setErr] = useState<string | null>(null);
  async function send() {
    setErr(null);
    try {
      await postJson(`/documents/${docId}/problems`, { message, page: context.page ?? undefined, value_ref: context.selected ?? undefined, context });
      onDone();
    } catch (e) { setErr((e as Error).message); }
  }
  return (
    <div className="modal" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h3>Report a problem</h3>
        <p className="muted small">
          Say what looks wrong or got in your way. {context.selected ? <>The value you have selected (<code>{context.selected}</code>) is attached.</> : "Select a value first to attach it."}
        </p>
        <textarea autoFocus value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. the narration of row 12 is cut off" />
        {err && <div className="error">{err}</div>}
        <div className="row"><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!message.trim()} onClick={send}>Send</button></div>
      </div>
    </div>
  );
}

/**
 * Repairs code found for failed checks: one explanation each, shown as before and after. Nothing
 * changes until a reviewer accepts; the checks then run again at once.
 */
function RepairList({ docId, repairs, onDone, onShow }: {
  docId: string; repairs: Repair[];
  onDone: (msg: string, changed?: { ref: string; from: string; to: string }[]) => void;
  onShow: (ref: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function decide(r: Repair, decision: "accept" | "dismiss") {
    setBusy(r.id); setErr(null);
    try {
      const out = await postJson<{ changed?: { ref: string; from: string; to: string }[] }>(`/documents/${docId}/repairs/${r.id}/${decision}`, {});
      onDone(decision === "accept" ? "Repair accepted; checks ran again" : "Suggestion dismissed", out.changed);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(null); }
  }
  const cell = (raw: string | null) => (raw ? <code>{raw}</code> : <span className="muted">empty</span>);
  return (
    <div className="repairs">
      <h3>Suggested repairs <span className="muted small">code found one explanation for a failed check</span></h3>
      {err && <p className="error small">{err}</p>}
      {repairs.map((r) => (
        <div key={r.id} className="repair">
          <div><strong>{REPAIR_TITLE[r.kind]}</strong> <span className="muted small">{r.explanation}</span></div>
          {r.changes.length > 0 && (
            <table className="small"><tbody>
              {r.changes.map((c) => (
                <tr key={c.ref}>
                  <td><button className="link" onClick={() => onShow(c.ref)}>{c.ref}</button></td>
                  <td>{cell(c.before.raw)}</td><td>→</td><td>{cell(c.after.raw)}</td>
                </tr>
              ))}
            </tbody></table>
          )}
          {r.insertRow && (
            <p className="small">Insert before row {r.insertRow.at + 1} (from page {r.insertRow.page}):{" "}
              {Object.entries(r.insertRow.row).map(([k, v]) => `${label(k)} ${v.raw ?? ""}`).join(" · ")}</p>
          )}
          {r.kind === "misread_digit" && (
            <p className="muted small">The page text prints the old digit, so the new value stays at “Needs a look”: check it on the page image.</p>
          )}
          <div className="row">
            <button className="btn primary" disabled={busy === r.id} onClick={() => decide(r, "accept")}>Accept</button>
            <button className="btn" disabled={busy === r.id} onClick={() => decide(r, "dismiss")}>Dismiss</button>
          </div>
        </div>
      ))}
    </div>
  );
}
