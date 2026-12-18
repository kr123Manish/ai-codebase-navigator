import { useState } from "react";
import { api, type Run } from "./api.js";

/** Third human checkpoint: nothing leaves this computer until the developer clicks. The PR is created on GitHub. */
export function PublishPanel({ run, onDone }: { run: Run; onDone: (r: Run) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pr = run.pullRequest;
  const impl = run.implementation;

  if (pr) {
    return (
      <section className="card">
        <h3>Pushed for review</h3>
        <p className="small">
          Commit <code>{pr.commit.slice(0, 8)}</code> is on branch <code>{pr.branch}</code> at {pr.remote}.
        </p>
        {pr.compareUrl ? (
          <a className="button primary" href={pr.compareUrl} target="_blank" rel="noopener noreferrer">
            Open the pull request page on GitHub
          </a>
        ) : (
          <p className="small muted">The remote is not on GitHub: open the pull request on your git host.</p>
        )}
      </section>
    );
  }

  const publish = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await api.publish(run.id));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h3>Share this change as a pull request</h3>
      <p className="small">
        Commits only the {impl?.files.length} changed files to <code>{impl?.branch}</code>, pushes the branch to{" "}
        <code>origin</code> with your git login, and gives you GitHub's page to create the PR. You click Create there.
      </p>
      <div className="actions">
        <button className="primary" disabled={busy} onClick={publish}>
          {busy ? "Pushing…" : "Commit and push"}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
