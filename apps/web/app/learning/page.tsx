"use client";
import { useCallback, useEffect, useState } from "react";
import { api, AuthError, postJson } from "../lib/api";
import { label } from "../lib/format";
import { SignInNotice } from "../session";

interface Profile {
  id: string; name: string; issuer: string; state: "candidate" | "trusted" | "retired"; source: string;
  origin: { document: string; name: string | null } | null;
  documents: number; approved_docs: number; corrections: number; health: { recent: number; failing: number };
  state_reason: string | null; state_changed_by: string | null; state_changed_at: string; created_at: string;
  ai_cost_usd: number | null; columns: Record<string, string>;
}
interface Ai { today_usd: number; calls_today: number; month_usd: number; cap_usd: number; provider: string | null }
interface Alias {
  id: string; kind: "column" | "field"; field: string; label: string; state: Profile["state"]; switched_off: boolean;
  state_reason: string | null; profile_name: string; issuer: string; source: string; documents: number;
}
interface Reading { raw: string | null; value: unknown }
interface Example {
  id: string; value_ref: string; field: string; state: Profile["state"]; state_reason: string | null; created_by: string;
  created_at: string; document_id: string; document_name: string | null; profile_name: string | null;
  region: { page: number; lines: string[] } | null;
  reading: { wrong: Reading; right: Reading; reason: string | null; not_on_page: boolean };
}
type Cond = { field: string; op: string; value?: string } | { all: Cond[] } | { any: Cond[] } | { not: Cond };
interface RuleItem {
  id: string; state: Profile["state"]; condition: Cond; action: { kind: string; from?: string; to?: string; a?: string; b?: string; field?: string };
  scope: { issuer: string; layoutVersion: number | null }; instruction: string | null; created_by: string; approved_by: string[];
  origin: { document: string; name: string | null } | null; documents: number; approved_docs: number; corrections: number;
  state_reason: string | null; created_at: string;
}

const OP_WORDS: Record<string, string> = { contains: "contains", starts_with: "starts with", ends_with: "ends with", equals: "is", is_empty: "is empty", not_empty: "is not empty" };
const field = (f: string) => (f === "line" ? "the line" : label(f).toLowerCase());
function condText(c: Cond): string {
  if ("all" in c) return c.all.map(condText).join(" and ");
  if ("any" in c) return c.any.map(condText).join(" or ");
  if ("not" in c) return `not (${condText(c.not)})`;
  return `${field(c.field)} ${OP_WORDS[c.op] ?? c.op}${c.value !== undefined ? ` “${c.value}”` : ""}`;
}
function actionText(a: RuleItem["action"]): string {
  switch (a.kind) {
    case "skip_row": return "drop the row";
    case "move_value": return `move ${field(a.from!)} to ${field(a.to!)}`;
    case "swap_values": return `swap ${field(a.a!)} and ${field(a.b!)}`;
    case "clear_value": return `clear ${field(a.field!)}`;
    case "merge_into_previous": return "join its narration to the row above";
    default: return a.kind;
  }
}

interface Mistake { value_ref: string; answer: unknown; given: unknown; by: string; at: string }
interface AuditItem {
  document_id: string; source_document_id: string; name: string; created_by: string; created_at: string;
  result: "waiting" | "passed" | "failed"; mistakes: Mistake[]; reviewed_by: string | null; status: string; answers: number;
}
interface Hold {
  id: string; user_email: string; reason: string; audit_document_id: string | null; held_corrections: number;
  created_at: string; cleared_by: string | null; cleared_at: string | null;
}
interface DocListItem { id: string; status: string; original_name: string; created_at: string }

interface Replay { documents: number; differences: { document: string; value_ref: string; approved: unknown; read: unknown }[] }

/** One row per label and field, listing every layout that prints it. */
function groupAliases(list: Alias[]) {
  const groups = new Map<string, { key: string; kind: Alias["kind"]; field: string; label: string; items: Alias[] }>();
  for (const a of list) {
    const key = `${a.kind}|${a.field}|${a.label.replace(/:$/, "").toLowerCase()}`;
    const g = groups.get(key) ?? { key, kind: a.kind, field: a.field, label: a.label.replace(/:$/, ""), items: [] };
    g.items.push(a);
    groups.set(key, g);
  }
  return [...groups.values()];
}

const SOURCE: Record<string, string> = {
  "hand-written": "written by a developer",
  investigator: "proposed by the AI investigator",
  "map-correction": "mapped on the page by a reviewer",
};

/**
 * Everything Verixel has learned, where it came from, what it does and how it is doing, with a
 * switch to turn any of it off: layouts, the labels they taught (aliases) and corrected examples.
 */
export default function Learning() {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [ai, setAi] = useState<Ai | null>(null);
  const [aliases, setAliases] = useState<Alias[]>([]);
  const [examples, setExamples] = useState<Example[]>([]);
  const [rules, setRules] = useState<RuleItem[]>([]);
  const [audits, setAudits] = useState<{ items: AuditItem[]; holds: Hold[] } | null>(null);
  const [approvedDocs, setApprovedDocs] = useState<DocListItem[]>([]);
  const [auditSource, setAuditSource] = useState("");
  const [me2, setMe2] = useState<{ email?: string } | null>(null);
  const [me, setMe] = useState<{ role: string } | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [replay, setReplay] = useState<{ id: string; r: Replay } | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, a, m, al, ex, ru] = await Promise.all([
        api<Profile[]>("/learning/profiles"), api<Ai>("/learning/ai"), api<{ role: string; email?: string }>("/auth/me"),
        api<Alias[]>("/learning/aliases"), api<Example[]>("/learning/examples"), api<RuleItem[]>("/learning/rules"),
      ]);
      setProfiles(p); setAi(a); setMe(m); setMe2(m); setAliases(al); setExamples(ex); setRules(ru);
      if (m.role === "admin") {
        const [au, docs] = await Promise.all([
          api<{ items: AuditItem[]; holds: Hold[] }>("/learning/audits"), api<DocListItem[]>("/documents"),
        ]);
        setAudits(au);
        const copies = new Set(au.items.map((i) => i.document_id));
        setApprovedDocs(docs.filter((d) => d.status === "approved" && !copies.has(d.id)));
      }
    } catch (e) { if (e instanceof AuthError) setSignedOut(true); else setMsg((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function act(p: Profile, action: "retire" | "restore" | "evaluate") {
    setMsg(null);
    try {
      const r = await postJson<{ promoted?: boolean; reason?: string | null }>(`/learning/profiles/${p.id}/${action}`, {});
      setMsg(action === "retire" ? `${p.name} switched off` : r.promoted ? `${p.name} is now trusted` : `${p.name} stays a candidate: ${r.reason}`);
      await load();
    } catch (e) { setMsg((e as Error).message); }
  }
  async function toggle(kind: "aliases" | "examples", id: string, on: boolean, what: string) {
    setMsg(null);
    try {
      await postJson(`/learning/${kind}/${id}/${on ? "on" : "off"}`, {});
      setMsg(`${what} switched ${on ? "on" : "off"}`);
      await load();
    } catch (e) { setMsg((e as Error).message); }
  }
  async function ruleAct(r: RuleItem, action: "approve" | "widen" | "retire" | "restore") {
    setMsg(null);
    try {
      const res = await postJson<{ promoted?: boolean; widened?: boolean; reason?: string | null }>(`/learning/rules/${r.id}/${action}`, {});
      setMsg(res.reason ? `Rule: ${res.reason}` : action === "approve" ? (res.promoted ? "Rule approved and now trusted" : "Rule approved") : action === "widen" ? "Rule widened to every layout; a candidate again" : `Rule ${action === "retire" ? "switched off" : "switched back on"}`);
      await load();
    } catch (e) { setMsg((e as Error).message); }
  }

  async function makeAudit() {
    setMsg(null);
    try {
      const r = await postJson<{ document_id: string; answers: number }>("/learning/audits", { document_id: auditSource });
      setMsg(`A copy is in the review queue with ${r.answers} known answers; reviewers can't tell it apart`);
      setAuditSource("");
      await load();
    } catch (e) { setMsg((e as Error).message); }
  }

  async function clearHold(h: Hold) {
    setMsg(null);
    try { await postJson(`/learning/holds/${h.id}/clear`, {}); setMsg(`Hold on ${h.user_email} cleared; their new corrections teach again`); await load(); }
    catch (e) { setMsg((e as Error).message); }
  }

  async function showReplay(p: Profile) {
    setReplay({ id: p.id, r: await api<Replay>(`/learning/profiles/${p.id}/replay`) });
  }

  if (signedOut) return <main><SignInNotice /></main>;
  if (!profiles) return <main className="muted">{msg ?? "Loading…"}</main>;
  const admin = me?.role === "admin";

  return (
    <main>
      <h2>Learning</h2>
      <p className="muted">
        Every layout Verixel can read. A new layout starts as a <strong>candidate</strong>: what it reads stays at “Needs a look”.
        It becomes <strong>trusted</strong> only after enough documents read with it were approved by different people and a replay
        reads every one of them exactly as approved. Corrections count against it: a trusted layout that keeps being corrected
        goes back to candidate, and a candidate is switched off.
      </p>
      {ai && (
        <p className="small">
          AI investigator: <strong>{ai.provider ? `on (${ai.provider === "groq" ? "Groq" : "Claude"})` : "off"}</strong> · today ${ai.today_usd.toFixed(2)} of ${ai.cap_usd.toFixed(2)} cap
          in {ai.calls_today} call{ai.calls_today === 1 ? "" : "s"} · this month ${ai.month_usd.toFixed(2)}
        </p>
      )}
      {msg && <div className="notice">{msg}</div>}
      <table className="list">
        <thead>
          <tr><th>Layout</th><th>State</th><th>Where it came from</th><th className="num">Documents</th><th className="num">Approved</th><th className="num">Corrections</th><th className="num" title="recent documents read with it that had a failed check, as read">Health</th><th>Why</th>{admin && <th />}</tr>
        </thead>
        <tbody>
          {profiles.map((p) => (
            <tr key={p.id}>
              <td>
                <strong>{p.issuer}</strong> <span className="muted small">{p.name}</span>
                <div className="muted small">{Object.entries(p.columns).map(([k, v]) => `${label(k)} “${v}”`).join(" · ")}</div>
              </td>
              <td><span className={`lstate ls-${p.state}`}>{label(p.state)}</span></td>
              <td className="small">
                {SOURCE[p.source] ?? p.source}
                {p.origin && <> from <a href={`/documents/${p.origin.document}`}>{p.origin.name ?? "a document"}</a></>}
                {p.ai_cost_usd != null && <span className="muted"> · AI ${p.ai_cost_usd.toFixed(3)}</span>}
                <div className="muted">{new Date(p.created_at).toLocaleDateString("en-IN")}</div>
              </td>
              <td className="num">{p.documents}</td>
              <td className="num">{p.approved_docs}</td>
              <td className="num">{p.corrections}</td>
              <td className="num small" title="recent documents (since its last state change) that had a failed check when read">
                {p.health.recent ? <span className={p.health.failing / p.health.recent >= 0.4 ? "error" : ""}>{p.health.failing} of {p.health.recent} failing</span> : <span className="muted">no reads yet</span>}
              </td>
              <td className="small">{p.state_reason ?? ""}{p.state_changed_by && p.state_changed_by !== "system" ? <span className="muted"> ({p.state_changed_by})</span> : null}</td>
              {admin && (
                <td className="actions"><div>
                  {p.state !== "retired"
                    ? <button className="btn" onClick={() => act(p, "retire")} title="stop using this layout">Switch off</button>
                    : <button className="btn" onClick={() => act(p, "restore")} title="use it again, as a candidate">Switch on</button>}
                  {p.state === "candidate" && <button className="btn" onClick={() => act(p, "evaluate")} title="check approvals and replay now">Check now</button>}
                  <button className="link" onClick={() => showReplay(p)}>Replay</button>
                </div></td>
              )}
            </tr>
          ))}
        </tbody>
      </table>

      <h3 className="section">Rules <span className="muted small">a condition and an action, for one bank&apos;s layout</span></h3>
      <p className="muted small">
        Made in review from what a reviewer said. A rule only moves or removes values read from the page. It is trusted after it
        changed enough approved documents with no correction against it, a clean replay, and a second person besides its author.
        Widening it to every layout of a bank also needs a second person.
      </p>
      <table className="list">
        <thead><tr><th>State</th><th>Rule</th><th>Scope</th><th>From</th><th className="num">Docs</th><th className="num">Corrections</th><th /></tr></thead>
        <tbody>
          {rules.map((r) => (
            <tr key={r.id}>
              <td><span className={`lstate ls-${r.state}`}>{label(r.state)}</span>
                {r.state_reason && <div className="muted small">{r.state_reason}</div>}</td>
              <td>When {condText(r.condition)}: {actionText(r.action)}
                {r.instruction && <div className="muted small">“{r.instruction}”</div>}</td>
              <td className="small">{r.scope.issuer}<div className="muted">{r.scope.layoutVersion === null ? "every layout" : `layout ${r.scope.layoutVersion}`}</div></td>
              <td className="small">{r.created_by}
                {r.origin && <div><a href={`/documents/${r.origin.document}`}>{r.origin.name ?? "document"}</a></div>}
                {r.approved_by.length > 0 && <div className="muted">approved by {r.approved_by.join(", ")}</div>}</td>
              <td className="num">{r.documents}<div className="muted small">{r.approved_docs} approved</div></td>
              <td className="num">{r.corrections}</td>
              <td className="small">
                {r.state !== "retired" && me2?.email !== r.created_by && !r.approved_by.includes(me2?.email ?? "") &&
                  <button className="link" onClick={() => ruleAct(r, "approve")}>approve</button>}
                {r.state !== "retired" && r.scope.layoutVersion !== null && me2?.email !== r.created_by &&
                  <> <button className="link" onClick={() => ruleAct(r, "widen")}>widen to every layout</button></>}
                {admin && (r.state === "retired"
                  ? <> <button className="link" onClick={() => ruleAct(r, "restore")}>switch on</button></>
                  : <> <button className="link" onClick={() => ruleAct(r, "retire")}>switch off</button></>)}
              </td>
            </tr>
          ))}
          {!rules.length && <tr><td colSpan={7} className="muted">No rules yet. Add one from a document in review.</td></tr>}
        </tbody>
      </table>

      {admin && audits && (<>
        <h3 className="section">Known-answer audits <span className="muted small">admins only</span></h3>
        <p className="muted small">
          A copy of an approved document goes into the review queue, unmarked; its approved values are the answers. A reviewer who
          changes a value away from its answer, or approves a wrong one, is shown here, and their corrections of the last
          14 days are held back: examples and rules they produced go back to candidate, and new corrections teach nothing until
          the hold is cleared. Audit copies never count for learning.
        </p>
        <div style={{ display: "flex", gap: ".5rem", alignItems: "center", marginBottom: ".5rem" }}>
          <select value={auditSource} onChange={(e) => setAuditSource(e.target.value)}>
            <option value="">Choose an approved document…</option>
            {approvedDocs.map((d) => <option key={d.id} value={d.id}>{d.original_name} · {new Date(d.created_at).toLocaleDateString()}</option>)}
          </select>
          <button className="btn" disabled={!auditSource} onClick={makeAudit}>Put a copy in the review queue</button>
        </div>
        <table className="list">
          <thead><tr><th>Result</th><th>Document</th><th>Reviewed by</th><th>Mistakes</th><th>Made by</th></tr></thead>
          <tbody>
            {audits.items.map((a) => (
              <tr key={a.document_id}>
                <td><span className={`lstate ${a.result === "failed" ? "ls-retired" : a.result === "passed" ? "ls-trusted" : "ls-candidate"}`}>
                  {a.result === "waiting" ? `waiting (${a.status.replace("_", " ")})` : a.result}</span></td>
                <td><a href={`/documents/${a.document_id}`}>{a.name}</a> <span className="muted small">{a.answers} answers · <a href={`/documents/${a.source_document_id}`}>source</a></span></td>
                <td className="small">{a.reviewed_by ?? <span className="muted">not yet</span>}</td>
                <td className="small">
                  {a.mistakes.length === 0 ? <span className="muted">none</span> : a.mistakes.map((m, i) => (
                    <div key={i}><code>{m.value_ref}</code>: answer {JSON.stringify(m.answer)}, given {JSON.stringify(m.given)} <span className="muted">by {m.by} at {m.at}</span></div>
                  ))}
                </td>
                <td className="small">{a.created_by}</td>
              </tr>
            ))}
            {!audits.items.length && <tr><td colSpan={5} className="muted">No audit copies yet.</td></tr>}
          </tbody>
        </table>
        <h3 className="section">Held reviewers</h3>
        <table className="list">
          <thead><tr><th>Reviewer</th><th>Why</th><th className="num">Corrections held</th><th>Since</th><th /></tr></thead>
          <tbody>
            {audits.holds.map((h) => (
              <tr key={h.id}>
                <td>{h.user_email}</td>
                <td className="small">{h.reason}</td>
                <td className="num">{h.held_corrections}</td>
                <td className="small">{new Date(h.created_at).toLocaleString()}</td>
                <td className="small">{h.cleared_at ? <span className="muted">cleared by {h.cleared_by}</span>
                  : <button className="link" onClick={() => clearHold(h)}>clear hold</button>}</td>
              </tr>
            ))}
            {!audits.holds.length && <tr><td colSpan={5} className="muted">No reviewer is held.</td></tr>}
          </tbody>
        </table>
      </>)}

      <h3 className="section">Labels <span className="muted small">aliases: words a layout prints for a field</span></h3>
      <p className="muted small">
        Learned from every saved layout and trusted with it. On a new layout they fill in the map and give the AI investigator
        hints; code still reads and checks every value.
      </p>
      <table className="list">
        <thead><tr><th>Label</th><th>Means</th><th>Layouts that print it</th><th className="num">Documents</th></tr></thead>
        <tbody>
          {groupAliases(aliases).map((g) => (
            <tr key={g.key}>
              <td>“{g.label}”</td>
              <td>{label(g.field)} <span className="muted small">{g.kind === "column" ? "column" : "header field"}</span></td>
              <td className="small">
                {g.items.map((a) => (
                  <div key={a.id} className="alias-use">
                    <span className={`lstate ls-${a.state}`}>{label(a.state)}</span> {a.issuer}{" "}
                    <span className="muted" title={a.state_reason ?? ""}>{a.profile_name}</span>
                    {admin && (a.switched_off
                      ? <button className="link" onClick={() => toggle("aliases", a.id, true, `“${a.label}” for ${a.issuer}`)}>switch on</button>
                      : <button className="link" onClick={() => toggle("aliases", a.id, false, `“${a.label}” for ${a.issuer}`)}>switch off</button>)}
                  </div>
                ))}
              </td>
              <td className="num">{g.items.reduce((n, a) => n + a.documents, 0)}</td>
            </tr>
          ))}
          {!aliases.length && <tr><td colSpan={4} className="muted">No labels yet.</td></tr>}
        </tbody>
      </table>

      <h3 className="section">Corrected examples <span className="muted small">a region of a page and its right reading</span></h3>
      <p className="muted small">
        Kept from every correction, for the layout that read it. Trusted once someone other than the person who corrected it
        approves the document. Model reading of scans will use them as examples (Phase 4).
      </p>
      <table className="list">
        <thead><tr><th>Document</th><th>Value</th><th>Read</th><th>Right</th><th>On the page</th><th>State</th>{admin && <th />}</tr></thead>
        <tbody>
          {examples.map((e) => (
            <tr key={e.id}>
              <td className="small"><a href={`/documents/${e.document_id}`}>{e.document_name ?? e.document_id.slice(0, 8)}</a>
                <div className="muted">{e.profile_name ?? "no layout"} · {e.created_by}</div></td>
              <td><code>{e.value_ref}</code></td>
              <td className="small">{e.reading.wrong.raw ?? <span className="muted">nothing</span>}</td>
              <td className="small">{e.reading.not_on_page ? <span className="muted">not on the page</span> : e.reading.right.raw}
                {e.reading.reason && <div className="muted">{e.reading.reason}</div>}</td>
              <td className="small region">{e.region ? e.region.lines.join(" ⏎ ") : <span className="muted">—</span>}</td>
              <td className="small"><span className={`lstate ls-${e.state}`}>{label(e.state)}</span>
                <div className="muted">{e.state_reason}</div></td>
              {admin && <td className="actions"><div>
                {e.state === "retired"
                  ? <button className="btn" onClick={() => toggle("examples", e.id, true, "Example")}>Switch on</button>
                  : <button className="btn" onClick={() => toggle("examples", e.id, false, "Example")}>Switch off</button>}
              </div></td>}
            </tr>
          ))}
          {!examples.length && <tr><td colSpan={7} className="muted">No corrections yet.</td></tr>}
        </tbody>
      </table>
      {replay && (
        <div className="modal" onClick={() => setReplay(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h3>Replay</h3>
            <p>Read {replay.r.documents} approved document{replay.r.documents === 1 ? "" : "s"} again with this layout:{" "}
              {replay.r.differences.length ? <strong>{replay.r.differences.length} value(s) differ from what was approved.</strong> : "every value matches what was approved."}</p>
            {replay.r.differences.length > 0 && (
              <table className="list small"><thead><tr><th>Document</th><th>Value</th><th>Approved</th><th>Read now</th></tr></thead>
                <tbody>{replay.r.differences.slice(0, 30).map((d, i) => (
                  <tr key={i}><td><a href={`/documents/${d.document}`}>{d.document.slice(0, 8)}</a></td><td><code>{d.value_ref}</code></td>
                    <td>{JSON.stringify(d.approved)}</td><td>{JSON.stringify(d.read)}</td></tr>))}</tbody></table>
            )}
            <div className="row"><span className="spacer" /><button className="btn" onClick={() => setReplay(null)}>Close</button></div>
          </div>
        </div>
      )}
    </main>
  );
}
