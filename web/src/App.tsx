import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type Mode, type RunSummary } from "./api.js";
import { RunView } from "./RunView.js";
import { StateBadge } from "./StateBadge.js";

export function App() {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [model, setModel] = useState("");

  const refreshRuns = useCallback(() => {
    // Keep the last list if the server is briefly unreachable.
    api.listRuns().then(setRuns).catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshRuns();
    api.config().then((c) => setModel(c.model)).catch(() => setModel(""));
  }, [refreshRuns]);

  return (
    <div className="layout">
      <aside className="sidebar">
        <h1>AI Codebase Navigator</h1>
        <p className="muted small">Ticket → plan → your approval → change → tests → review</p>
        <button className="primary wide" onClick={() => setSelected(null)}>
          + New run
        </button>
        <h2 className="sidebar-heading">Runs</h2>
        {runs.length === 0 && <p className="muted small">No runs yet.</p>}
        <ul className="run-list">
          {runs.map((r) => (
            <li key={r.id}>
              <button className={`run-item ${selected === r.id ? "active" : ""}`} onClick={() => setSelected(r.id)}>
                <span className="run-title">{r.title || r.id.slice(0, 8)}</span>
                <span className="run-meta">
                  <StateBadge state={r.state} /> {r.mode !== "claude" && <span className="tag">demo</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <main className="main">
        {selected ? (
          <RunView key={selected} id={selected} onChange={refreshRuns} />
        ) : (
          <NewRunForm
            model={model}
            onCreated={(id) => {
              refreshRuns();
              setSelected(id);
            }}
          />
        )}
      </main>
    </div>
  );
}

function NewRunForm({ model, onCreated }: { model: string; onCreated: (id: string) => void }) {
  const [ticket, setTicket] = useState("");
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [mode, setMode] = useState<Mode>("demo");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadDemo() {
    setBusy(true);
    setError(null);
    try {
      const demo = await api.setupDemo();
      setTicket(demo.ticket);
      setWorkspaceRoot(demo.workspaceRoot);
      setMode((m) => (m === "claude" ? "demo" : m));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const run = await api.createRun({ ticket, workspaceRoot, mode });
      onCreated(run.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card form" onSubmit={submit}>
      <h2>New run</h2>
      <div className="callout">
        <strong>No API key yet?</strong> Load the demo: a fresh copy of a small invoice service and ticket INV-42.
        In demo mode Claude's answers are <em>pre-scripted</em>; everything else (guards, validation, approval, git branch,
        real <code>npm test</code>, audit log) runs for real.
        <div>
          <button type="button" className="secondary" onClick={loadDemo} disabled={busy}>
            Load demo repo + ticket
          </button>
        </div>
      </div>

      <label>
        Ticket
        <textarea value={ticket} onChange={(e) => setTicket(e.target.value)} rows={9} placeholder="Paste the Jira ticket text…" />
      </label>
      <label>
        Repository folder (local git repo with no uncommitted changes)
        <input value={workspaceRoot} onChange={(e) => setWorkspaceRoot(e.target.value)} placeholder="C:\path\to\repo" />
      </label>
      <fieldset className="modes">
        <legend>Mode</legend>
        <label className="radio">
          <input type="radio" checked={mode === "demo"} onChange={() => setMode("demo")} /> Demo (scripted, no AI, works only
          with the demo repo)
        </label>
        <label className="radio">
          <input type="radio" checked={mode === "demo_repair"} onChange={() => setMode("demo_repair")} /> Demo where the first
          attempt fails its tests (scripted, no AI), so you decide what happens next
        </label>
        <label className="radio">
          <input type="radio" checked={mode === "claude"} onChange={() => setMode("claude")} /> Claude API ({model || "…"}),
          needs <code>ant auth login</code> or <code>ANTHROPIC_API_KEY</code>
        </label>
      </fieldset>
      {error && <p className="error">{error}</p>}
      <button className="primary" type="submit" disabled={busy || ticket.trim().length < 10 || !workspaceRoot.trim()}>
        {busy ? "Working…" : "Start: explore and plan"}
      </button>
    </form>
  );
}
