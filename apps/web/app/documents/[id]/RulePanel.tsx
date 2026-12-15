"use client";
import { useEffect, useState } from "react";
import { api, postJson } from "../../lib/api";
import { label, STATUS, type Status } from "../../lib/format";

type Op = "contains" | "starts_with" | "ends_with" | "equals" | "is_empty" | "not_empty";
interface Cond { field: string; op: Op; value: string }
type ActionKind = "skip_row" | "move_value" | "swap_values" | "clear_value" | "merge_into_previous";

type Leaf = { field?: string; op?: string; value?: string };
interface Proposal {
  condition: Leaf | { all: Leaf[] }; allLayouts?: boolean;
  action: { kind: string; from?: string; to?: string; a?: string; b?: string; field?: string };
}
interface Preview {
  rule: { scope: { issuer: string; layoutVersion: number | null } };
  changes: { row: number; action: string; description: string }[];
  before: { summary: Record<Status, number>; failed: string[] };
  after: { summary: Record<Status, number>; failed: string[] };
  replay: { documents: number; harmed: number; fixed: number;
    examples: { name: string; value_ref: string; approved: unknown; with_rule: unknown; harm: boolean }[] };
}

const OPS: Record<Op, string> = {
  contains: "contains", starts_with: "starts with", ends_with: "ends with", equals: "is exactly",
  is_empty: "is empty", not_empty: "is not empty",
};
const ACTIONS: Record<ActionKind, string> = {
  skip_row: "drop the row (it is not a transaction)",
  move_value: "move a value to another column",
  swap_values: "swap two columns",
  clear_value: "clear a value (it is not one)",
  merge_into_previous: "join its narration to the row above",
};
const needsValue = (op: Op) => op !== "is_empty" && op !== "not_empty";

/**
 * Say it in words, as a structured rule: a condition on a row and one action from a fixed list.
 * Nothing is saved until the preview shows what changes here and a replay over approved documents
 * shows nothing that was right would change. A saved rule is a candidate for this bank's layout.
 */
export function RulePanel({ docId, columns, suggestion, onClose, onSaved }: {
  docId: string;
  columns: string[];
  /** The selected row's narration, to start the condition from. */
  suggestion?: string;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const fields = [...columns, "line"];
  // Start from the statement columns when they are there, else the type's first columns.
  const pick = (want: string, n: number) => (columns.includes(want) ? want : columns[n] ?? want);
  const [conds, setConds] = useState<Cond[]>([{ field: pick("narration", 1), op: "contains", value: suggestion ?? "" }]);
  const [action, setAction] = useState<ActionKind>("skip_row");
  const [a, setA] = useState(pick("credit", 0));
  const [b, setB] = useState(pick("debit", 1));
  const [allLayouts, setAllLayouts] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [aiOn, setAiOn] = useState(false);
  const [explained, setExplained] = useState<string | null>(null);
  useEffect(() => { api<{ provider: string | null }>("/learning/ai").then((a) => setAiOn(!!a.provider)).catch(() => {}); }, []);

  /** The interpreter's draft fills the form; the reviewer still previews and saves it. */
  async function interpret() {
    setBusy(true); setErr(null); setExplained(null); setPreview(null);
    try {
      const r = await postJson<{ ok: boolean; proposal: Proposal | null; explanation: string | null; reason: string | null }>(
        `/documents/${docId}/rules/interpret`, { instruction });
      if (!r.ok || !r.proposal) { setErr(`The AI did not propose a rule: ${r.reason ?? "no reason given"}`); return; }
      const c = r.proposal.condition;
      const leaves = "all" in c ? c.all : [c];
      if (!leaves.every((l) => "field" in l)) { setErr("The AI proposed a condition this form can't show; build it by hand."); return; }
      setConds(leaves.map((l) => ({ field: l.field!, op: l.op as Op, value: l.value ?? "" })));
      const a2 = r.proposal.action;
      setAction(a2.kind as ActionKind);
      if (a2.kind === "move_value") { setA(a2.from!); setB(a2.to!); }
      if (a2.kind === "swap_values") { setA(a2.a!); setB(a2.b!); }
      if (a2.kind === "clear_value") setA(a2.field!);
      setAllLayouts(!!r.proposal.allLayouts);
      setExplained(r.explanation ?? "The AI filled in the rule below.");
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  const proposal = () => {
    const cs = conds.map((c) => (needsValue(c.op) ? { field: c.field, op: c.op, value: c.value.trim() } : { field: c.field, op: c.op }));
    const act = action === "move_value" ? { kind: action, from: a, to: b }
      : action === "swap_values" ? { kind: action, a, b }
      : action === "clear_value" ? { kind: action, field: a }
      : { kind: action };
    return { condition: cs.length === 1 ? cs[0] : { all: cs }, action: act, allLayouts, instruction: instruction.trim() || null };
  };
  const edit = (i: number, patch: Partial<Cond>) => { setConds(conds.map((c, j) => (j === i ? { ...c, ...patch } : c))); setPreview(null); };

  async function run(save: boolean) {
    setBusy(true); setErr(null);
    try {
      if (save) {
        await postJson(`/documents/${docId}/rules`, proposal());
        onSaved("Rule saved as a candidate; reading the document again");
      } else {
        setPreview(await postJson<Preview>(`/documents/${docId}/rules/preview`, proposal()));
      }
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  const colSelect = (v: string, set: (x: string) => void) => (
    <select value={v} onChange={(e) => { set(e.target.value); setPreview(null); }}>{columns.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select>
  );
  const blank = conds.some((c) => needsValue(c.op) && !c.value.trim());
  const worse = !!preview && (preview.after.summary.check_failed ?? 0) > (preview.before.summary.check_failed ?? 0);

  return (
    <div className="data mapper rules">
      <div className="row" style={{ display: "flex", alignItems: "center", gap: ".5rem" }}>
        <h3 style={{ margin: 0 }}>Add a rule</h3>
        <span className="spacer" />
        <button className="link" onClick={onClose}>Back to review</button>
      </div>
      <p className="muted small">
        A rule changes how rows of this bank&apos;s layout are taken. It only moves or removes what was read from the page;
        it never types a value. It starts as a candidate: values it touches stay Needs a look until it is trusted.
      </p>

      <label className="small">In words (kept with the rule)
        <input className="wide" value={instruction} placeholder='e.g. "ignore the rows that say Balance B/F"' onChange={(e) => setInstruction(e.target.value)} />
      </label>

      {aiOn && (
        <div style={{ margin: ".35rem 0" }}>
          <button className="btn" disabled={busy || !instruction.trim()} onClick={interpret}
                  title="the AI turns your words into a rule below; you still preview and save it">Write the rule from my words (AI)</button>
        </div>
      )}
      {explained && <p className="known-note small">AI: {explained} Check the preview before saving.</p>}

      <h3>When a row&apos;s</h3>
      {conds.map((c, i) => (
        <div key={i} className="cond">
          {i > 0 && <span className="muted small">and</span>}
          <select value={c.field} onChange={(e) => edit(i, { field: e.target.value })}>
            {fields.map((f) => <option key={f} value={f}>{f === "line" ? "whole printed line" : label(f)}</option>)}
          </select>
          <select value={c.op} onChange={(e) => edit(i, { op: e.target.value as Op })}>
            {Object.entries(OPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          {needsValue(c.op) && <input value={c.value} onChange={(e) => edit(i, { value: e.target.value })} />}
          {conds.length > 1 && <button className="link" onClick={() => { setConds(conds.filter((_, j) => j !== i)); setPreview(null); }}>remove</button>}
        </div>
      ))}
      {conds.length < 4 && <button className="link small" onClick={() => setConds([...conds, { field: pick("debit", 0), op: "is_empty", value: "" }])}>+ and another condition</button>}

      <h3>Then</h3>
      <div className="cond">
        <select value={action} onChange={(e) => { setAction(e.target.value as ActionKind); setPreview(null); }}>
          {Object.entries(ACTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {action === "move_value" && <>from {colSelect(a, setA)} to {colSelect(b, setB)}</>}
        {action === "swap_values" && <>{colSelect(a, setA)} and {colSelect(b, setB)}</>}
        {action === "clear_value" && colSelect(a, setA)}
      </div>
      <label className="small"><input type="checkbox" checked={allLayouts} onChange={(e) => { setAllLayouts(e.target.checked); setPreview(null); }} />
        {" "}every layout of this bank (needs a second person to stay that wide)</label>

      <div style={{ display: "flex", gap: ".5rem", margin: ".75rem 0" }}>
        <button className="btn" disabled={busy || blank} onClick={() => run(false)}>Preview</button>
        <button className="btn primary" disabled={busy || !preview || !preview.changes.length || preview.replay.harmed > 0 || worse} onClick={() => run(true)}
                title={!preview ? "preview first" : undefined}>Save as candidate rule</button>
      </div>
      {err && <p className="error">{err}</p>}

      {preview && (
        <div className="preview">
          <p><strong>On this document:</strong> {preview.changes.length ? `${preview.changes.length} change(s)` : "changes nothing"}</p>
          <ul className="small">{preview.changes.slice(0, 12).map((c, i) => <li key={i}>{c.description}</li>)}</ul>
          {worse && <p className="error">This makes the document&apos;s checks worse: the rule is probably too broad. Narrow the condition.</p>}
          <p className="small">
            Failed checks: {preview.before.failed.length} → {preview.after.failed.length}
            {" · "}{(["check_failed", "needs_look", "verified"] as Status[]).map((s) => `${STATUS[s].label} ${preview.before.summary[s] ?? 0} → ${preview.after.summary[s] ?? 0}`).join(" · ")}
          </p>
          <p>
            <strong>Replay</strong> over {preview.replay.documents} approved document(s) of {preview.rule.scope.issuer}
            {preview.rule.scope.layoutVersion === null ? " (every layout)" : ` (layout ${preview.rule.scope.layoutVersion})`}:{" "}
            {preview.replay.harmed
              ? <span className="error">{preview.replay.harmed} approved value(s) that were right would change. Narrow the condition.</span>
              : `nothing that was right changes${preview.replay.fixed ? `; ${preview.replay.fixed} value(s) corrected by hand would now be read right` : ""}.`}
          </p>
          {preview.replay.examples.length > 0 && (
            <table><tbody>
              {preview.replay.examples.slice(0, 8).map((x, i) => (
                <tr key={i} className={x.harm ? "harm" : ""}><td>{x.name}</td><td><code>{x.value_ref}</code></td>
                  <td>approved {JSON.stringify(x.approved)}</td><td>with rule {JSON.stringify(x.with_rule)}</td></tr>
              ))}
            </tbody></table>
          )}
        </div>
      )}
    </div>
  );
}
