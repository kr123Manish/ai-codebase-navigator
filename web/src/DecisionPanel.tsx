import { useState } from "react";
import { api, type Run } from "./api.js";

/** Shown when tests failed or the reviewer found problems. The run cannot finish until the developer decides. */
export function DecisionPanel({ run, onDone }: { run: Run; onDone: (r: Run) => void }) {
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canRepair = run.allowedEvents.includes("request_repair");

  const act = async (fn: () => Promise<Run>) => {
    setBusy(true);
    setError(null);
    try {
      onDone(await fn());
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <section className="card approval">
      <h3>This change has problems. What should happen?</h3>
      <ul>
        {(run.attention ?? []).map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      {canRepair ? (
        <>
          <label>
            Instruction for the repair (optional)
            <textarea rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="What did it get wrong?" />
          </label>
          <p className="small muted">
            You get one repair. It may edit only the {run.plan?.changes.length} approved files, then tests and review run again.
          </p>
        </>
      ) : (
        <p className="small muted">The one repair round is used. The change is uncommitted, so you can fix it by hand on the branch.</p>
      )}
      <div className="actions">
        {canRepair && (
          <button className="primary" disabled={busy} onClick={() => act(() => api.repair(run.id, feedback))}>
            Request repair
          </button>
        )}
        <button className="secondary" disabled={busy} onClick={() => act(() => api.accept(run.id))}>
          Accept as is
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
