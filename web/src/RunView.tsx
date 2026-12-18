import { useEffect, useState } from "react";
import { ApiError, api, type AuditEntry, type CommandResult, type Plan, type Review, type Run, type State } from "./api.js";
import { DecisionPanel } from "./DecisionPanel.js";
import { PublishPanel } from "./PublishPanel.js";
import { UsageSection } from "./UsageSection.js";
import { StateBadge } from "./StateBadge.js";

const STEPS: { label: string; states: State[] }[] = [
  { label: "Explore & plan", states: ["CREATED", "EXPLORING", "PLAN_READY"] },
  { label: "Your approval", states: ["AWAITING_APPROVAL"] },
  { label: "Implement", states: ["IMPLEMENTING"] },
  { label: "Test", states: ["VERIFYING"] },
  { label: "Review", states: ["REVIEWING", "AWAITING_DECISION"] },
  { label: "Done", states: ["COMPLETED"] },
];

const ACTIVE: State[] = ["CREATED", "EXPLORING", "PLAN_READY", "IMPLEMENTING", "VERIFYING", "REVIEWING"];

const POLL_MS = 1000;
const MAX_RETRY_MS = 10_000;

/** Render with key={id}, so switching runs starts from a clean state. */
export function RunView({ id, onChange }: { id: string; onChange: () => void }) {
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  /** Increased after each decision: polling stops while a run waits for the developer and must start again. */
  const [decisions, setDecisions] = useState(0);

  useEffect(() => {
    let stopped = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const r = await api.getRun(id);
        if (stopped) return;
        setRun(r);
        setOffline(false);
        failures = 0;
        if (ACTIVE.includes(r.workflow.state)) timer = setTimeout(load, POLL_MS);
        else onChange();
      } catch (e) {
        if (stopped) return;
        // A 4xx answer (e.g. run not found) will not change by asking again; anything else may be temporary.
        if (e instanceof ApiError && e.status < 500) return setError(e.message);
        setOffline(true);
        timer = setTimeout(load, Math.min(POLL_MS * 2 ** failures++, MAX_RETRY_MS));
      }
    };
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id, onChange, decisions]);

  if (error) return <p className="error">{error}</p>;
  const connection = offline && <p className="warning" role="status">Lost the connection to the server. Retrying…</p>;
  if (!run) return connection || <p className="muted">Loading…</p>;

  const refresh = (r: Run) => {
    setRun(r);
    setDecisions((n) => n + 1);
    onChange();
  };

  return (
    <div className="run">
      {connection}
      <header className="run-header">
        <div>
          <h2>{run.ticket.split(/\r?\n/)[0]}</h2>
          <p className="muted small">
            Run {run.id.slice(0, 8)} · {run.mode !== "claude" ? "demo mode (scripted, no AI)" : `Claude API · ${run.model}`} ·{" "}
            <code>{run.workspaceRoot}</code>
          </p>
        </div>
        <StateBadge state={run.workflow.state} />
      </header>

      <Stepper state={run.workflow.state} failed={run.workflow.state === "FAILED"} history={run.history.map((h) => h.from)} />
      {run.progress && ACTIVE.includes(run.workflow.state) && <p className="progress">⏳ {run.progress}</p>}
      {run.workflow.state === "FAILED" && <p className="error">Run failed: {run.lastError}</p>}

      {run.workflow.state === "AWAITING_APPROVAL" && <ApprovalPanel run={run} onDone={refresh} />}
      {run.workflow.state === "AWAITING_DECISION" && <DecisionPanel run={run} onDone={refresh} />}
      {run.workflow.state === "COMPLETED" && run.implementation && <PublishPanel run={run} onDone={refresh} />}
      {run.workflow.state === "COMPLETED" && run.attention && (
        <p className="warning">You accepted this change as is: {run.attention.join(" ")}</p>
      )}
      {run.review && <ReviewSection review={run.review} />}
      {run.verification && <VerificationSection results={run.verification} />}
      {run.implementation && (
        <section className="card">
          <h3>Change on branch <code>{run.implementation.branch}</code></h3>
          <p className="small muted">
            {run.pullRequest ? `Committed as ${run.pullRequest.commit.slice(0, 8)} and pushed` : "Uncommitted"}, based on{" "}
            <code>{run.implementation.baseBranch}</code>. {run.implementation.notes}
          </p>
          <Diff diff={run.implementation.diff} />
        </section>
      )}
      {run.previousAttempts?.map((a, i) => (
        <details className="card" key={i}>
          <summary>Attempt {i + 1}, before your repair request</summary>
          <List title="Problems" items={a.attention} />
          <List title="Your instruction" items={a.feedback ? [a.feedback] : []} />
          <VerificationSection results={a.verification} />
          <ReviewSection review={a.review} />
          <Diff diff={a.implementation.diff} />
        </details>
      ))}
      <UsageSection run={run} />
      {run.plan && <PlanSection plan={run.plan} warnings={run.planWarnings ?? []} replans={run.workflow.replanCount} feedback={run.feedback} />}
      {run.report && (
        <details className="card">
          <summary>Final report (markdown)</summary>
          <pre className="report">{run.report}</pre>
        </details>
      )}
      <AuditSection id={run.id} state={run.workflow.state} />
      <details className="card">
        <summary>Ticket</summary>
        <pre className="report">{run.ticket}</pre>
      </details>
    </div>
  );
}

function Stepper({ state, failed, history }: { state: State; failed: boolean; history: State[] }) {
  const current = STEPS.findIndex((s) => s.states.includes(state));
  // For a failed run, the step that failed is the last state before FAILED.
  const failedAt = failed ? STEPS.findIndex((s) => s.states.includes(history.at(-1) ?? "CREATED")) : -1;
  return (
    <ol className="stepper">
      {STEPS.map((step, i) => {
        const status = failed
          ? i < failedAt ? "done" : i === failedAt ? "failed" : "todo"
          : state === "COMPLETED" || i < current ? "done" : i === current ? "current" : "todo";
        return (
          <li key={step.label} className={`step step-${status}`}>
            <span className="dot">{status === "done" ? "✓" : status === "failed" ? "✕" : i + 1}</span>
            {step.label}
          </li>
        );
      })}
    </ol>
  );
}

function ApprovalPanel({ run, onDone }: { run: Run; onDone: (r: Run) => void }) {
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (fn: () => Promise<Run>) => {
    setBusy(true);
    setError(null);
    try {
      onDone(await fn());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card approval">
      <h3>Your decision</h3>
      <p className="small">
        Nothing has been changed yet. If you approve, the tool creates a new git branch and may edit <strong>only</strong> these{" "}
        {run.plan?.changes.length} files, then runs <code>{run.plan?.testStrategy.commandIds.join(", ") || "no commands"}</code>.
      </p>
      <div className="actions">
        <button className="primary" disabled={busy} onClick={() => act(() => api.approve(run.id))}>
          Approve plan
        </button>
      </div>
      <label>
        Or reject with feedback (the plan will be redone, max 3 times)
        <textarea rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="What should change in the plan?" />
      </label>
      <button className="secondary" disabled={busy || feedback.trim().length < 3} onClick={() => act(() => api.reject(run.id, feedback))}>
        Reject and re-plan
      </button>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

function PlanSection({ plan, warnings, replans, feedback }: { plan: Plan; warnings: string[]; replans: number; feedback: string[] }) {
  return (
    <section className="card">
      <h3>Plan {replans > 0 && <span className="tag">re-planned {replans}×</span>}</h3>
      <p>{plan.summary}</p>
      {feedback.length > 0 && <List title="Your feedback" items={feedback} />}
      <h4>Files to change (write scope after approval)</h4>
      <table>
        <tbody>
          {plan.changes.map((c) => (
            <tr key={c.path}>
              <td>
                <span className={`tag ${c.action === "create" ? "tag-create" : ""}`}>{c.action}</span>
              </td>
              <td>
                <code>{c.path}</code>
              </td>
              <td>{c.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="grid2">
        <List title="Acceptance criteria" items={plan.acceptanceCriteria} />
        <List title="Existing patterns found" items={plan.existingPatterns} />
        <List title="Open questions" items={plan.openQuestions} />
        <List title="Assumptions" items={plan.assumptions} />
        <List title="Risks" items={plan.risks} />
        <List title="Tests" items={[...plan.testStrategy.newOrUpdatedTests, ...plan.testStrategy.commandIds.map((c) => `run: ${c}`)]} />
      </div>
      <List title="Relevant files read" items={plan.relevantFiles.map((f) => `${f.path}: ${f.reason}`)} />
      {warnings.length > 0 && <List title="Validator warnings" items={warnings} />}
    </section>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <h4>{title}</h4>
      <ul>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function VerificationSection({ results }: { results: CommandResult[] }) {
  return (
    <section className="card">
      <h3>Tests (real command output)</h3>
      {results.length === 0 && <p className="muted">No verification commands ran.</p>}
      {results.map((r) => {
        const ok = r.exitCode === 0 && !r.timedOut;
        return (
          <details key={r.commandId} open={!ok}>
            <summary>
              <span className={`badge ${ok ? "badge-completed" : "badge-failed"}`}>{ok ? "passed" : r.timedOut ? "timed out" : `exit ${r.exitCode}`}</span>{" "}
              <code>{r.display}</code> · {(r.durationMs / 1000).toFixed(1)}s
            </summary>
            <pre className="output">{`${r.stdout}${r.stderr ? `\n--- stderr ---\n${r.stderr}` : ""}`}</pre>
          </details>
        );
      })}
    </section>
  );
}

function ReviewSection({ review }: { review: Review }) {
  const tone = review.verdict === "looks_good" ? "completed" : review.verdict === "needs_changes" ? "awaiting_approval" : "failed";
  return (
    <section className="card">
      <h3>
        Independent review <span className={`badge badge-${tone}`}>{review.verdict.replace("_", " ")}</span>
      </h3>
      <p>{review.summary}</p>
      {review.acceptanceCriteria.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Criterion</th>
              <th>Status</th>
              <th>Evidence</th>
            </tr>
          </thead>
          <tbody>
            {review.acceptanceCriteria.map((c, i) => (
              <tr key={i}>
                <td>{c.criterion}</td>
                <td>
                  <span className={`badge badge-${c.status === "met" ? "completed" : c.status === "not_met" ? "failed" : "awaiting_approval"}`}>{c.status}</span>
                </td>
                <td className="small">{c.evidence}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <List title="Findings" items={review.findings.map((f) => `[${f.severity}]${f.file ? ` ${f.file}:` : ""} ${f.message}`)} />
      <List title="Unresolved" items={review.unresolved} />
    </section>
  );
}

function Diff({ diff }: { diff: string }) {
  if (!diff.trim()) return <p className="muted">No changes.</p>;
  return (
    <pre className="diff">
      <code>
      {diff.trimEnd().split("\n").map((line, i) => {
        const cls = line.startsWith("+++") || line.startsWith("---") ? "meta" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : line.startsWith("@@") ? "hunk" : line.startsWith("diff ") ? "meta" : "";
        return (
          <span key={i} className={cls}>
            {line}
          </span>
        );
      })}
      </code>
    </pre>
  );
}

function AuditSection({ id, state }: { id: string; state: State }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (open) api.getAudit(id).then(setEntries).catch(() => setEntries([]));
  }, [id, open, state]);

  return (
    <details className="card" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>Audit log {entries && `(${entries.length} entries)`}</summary>
      {entries && (
        <table className="audit">
          <tbody>
            {entries.map((e, i) => (
              <tr key={i}>
                <td className="small muted">{new Date(e.at).toLocaleTimeString()}</td>
                <td>
                  <span className="tag">{e.kind}</span>
                </td>
                <td className="small">
                  <code>{summarise(e)}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}

function summarise(e: AuditEntry): string {
  const d = e.data;
  switch (e.kind) {
    case "transition":
      return `${String(d.from)} → ${String(d.to)}`;
    case "transition_rejected":
      return `refused: ${String(d.event)} in ${String(d.from)}`;
    case "llm_call":
      return `${String(d.stage)} turn ${String(d.turn)} · ${String(d.model)} · stop=${String(d.stopReason)}`;
    case "tool_call":
      return `${String(d.stage ?? "")} ${String(d.name)} ${d.ok === false ? `✕ ${String(d.error ?? (d.errors as string[] | undefined)?.join("; ") ?? "")}` : "✓"} ${d.input ? JSON.stringify(d.input) : ""}`;
    case "command":
      return `${String(d.display)} → exit ${String(d.exitCode)}`;
    default:
      return JSON.stringify(d).slice(0, 200);
  }
}
