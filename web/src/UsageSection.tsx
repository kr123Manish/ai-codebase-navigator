import { useEffect, useState } from "react";
import { api, type Run, type StageUsage, type UsageSummary } from "./api.js";

const usd = (n: number | null) => (n === null ? "unknown" : `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`);
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** Time, tokens and estimated cost per stage. Demo runs show time only: their token counts are placeholders. */
export function UsageSection({ run }: { run: Run }) {
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const state = run.workflow.state;

  useEffect(() => {
    let stopped = false;
    api
      .getUsage(run.id)
      .then((u) => !stopped && setUsage(u))
      .catch(() => undefined); // extra information only; the run itself reports connection problems
    return () => {
      stopped = true;
    };
  }, [run.id, state]);

  if (!usage || usage.stages.length === 0) return null;
  const real = run.mode === "claude";
  const cells = (u: Omit<StageUsage, "stage">) => (
    <>
      <td>{u.calls}</td>
      <td>{seconds(u.durationMs)}</td>
      {real && (
        <>
          <td>{u.inputTokens.toLocaleString("en-US")}</td>
          <td>{u.outputTokens.toLocaleString("en-US")}</td>
          <td>{usd(u.costUsd)}</td>
        </>
      )}
    </>
  );

  return (
    <section className="card">
      <h3>{real ? "Time and cost" : "Time"}</h3>
      <table className="numbers">
        <thead>
          <tr>
            <th>Stage</th>
            <th>Calls</th>
            <th>Time</th>
            {real && (
              <>
                <th>Input tokens</th>
                <th>Output tokens</th>
                <th>Est. cost</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {usage.stages.map((s) => (
            <tr key={s.stage}>
              <td>{s.stage}</td>
              {cells(s)}
            </tr>
          ))}
          <tr className="total">
            <td>Total</td>
            {cells(usage.total)}
          </tr>
        </tbody>
      </table>
      <p className="small muted">
        {real
          ? "Cost is estimated from list prices; the Claude Console shows the billed amount."
          : "Scripted demo: no AI was called, so there are no tokens or costs."}
      </p>
    </section>
  );
}
