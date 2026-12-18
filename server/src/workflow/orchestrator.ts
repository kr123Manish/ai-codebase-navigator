import { stat } from "node:fs/promises";
import type { LLMClient } from "../llm/llmClient.js";
import { buildReport } from "../stages/report.js";
import { explorePlan } from "../stages/explorePlan.js";
import { implementPlan } from "../stages/implement.js";
import { reviewChange } from "../stages/review.js";
import { runVerification } from "../stages/verify.js";
import type { AuditFn } from "../stages/toolLoop.js";
import type { RunMode, RunRecord, RunStore } from "../store/runStore.js";
import { CommandRunner, type CommandSpec } from "../tools/commandRunner.js";
import { FsTools } from "../tools/fsTools.js";
import { Git, GitError } from "../tools/git.js";
import { cleanText, compareUrl, parseGitHubRemote, titleFromTicket } from "../tools/pullRequest.js";
import { WorkspaceGuard } from "../tools/workspaceGuard.js";
import { attentionReasons } from "./attention.js";
import { TERMINAL_STATES, WAITING_STATES } from "./stateMachine.js";

export class WorkspaceError extends Error {
  override readonly name = "WorkspaceError";
}

export class PublishError extends Error {
  override readonly name = "PublishError";
}

export interface OrchestratorDeps {
  store: RunStore;
  llmFor: (mode: RunMode) => LLMClient;
  commands: readonly CommandSpec[];
}

/**
 * Deterministic driver of a run. It decides when each stage runs; stages (and the LLM inside them) never change
 * the workflow state themselves. Long stages run in the background; the API returns immediately and the UI polls.
 */
export class Orchestrator {
  private readonly tasks = new Map<string, Promise<void>>();
  private readonly runner: CommandRunner;

  constructor(private readonly deps: OrchestratorDeps) {
    this.runner = new CommandRunner(deps.commands);
  }

  get commandIds(): string[] {
    return this.runner.allowedIds();
  }

  async createRun(input: { ticket: string; workspaceRoot: string; mode: RunMode }): Promise<RunRecord> {
    const guard = await openWorkspace(input.workspaceRoot);
    const git = await Git.open(guard.root);
    if (!(await git.isRepo())) throw new WorkspaceError("workspace is not a git repository (changes are made on a new branch)");
    if (!(await git.isClean())) throw new WorkspaceError("workspace has uncommitted changes; commit or stash them first");

    const llm = this.deps.llmFor(input.mode);
    const run = await this.deps.store.create({ ticket: input.ticket, workspaceRoot: guard.root, mode: input.mode, model: llm.model });
    this.background(run.id, () => this.explore(run.id));
    return run;
  }

  async approve(id: string): Promise<RunRecord> {
    const run = await this.deps.store.applyEvent(id, { type: "approve" });
    this.background(id, () => this.implementAndFinish(id));
    return run;
  }

  async reject(id: string, feedback: string): Promise<RunRecord> {
    const run = await this.deps.store.applyEvent(id, { type: "reject", feedback });
    this.background(id, () => this.explore(id));
    return run;
  }

  /** The developer keeps the change despite the problems; the report records that. */
  async acceptAsIs(id: string): Promise<RunRecord> {
    await this.deps.store.applyEvent(id, { type: "accept_as_is" });
    return this.writeReport(id);
  }

  /** The developer asks for one repair round. Refused if the files changed since the review. */
  async requestRepair(id: string, feedback: string): Promise<RunRecord> {
    const { store } = this.deps;
    const before = await store.get(id);
    // In any other state, skip the file check and let the state machine refuse the event.
    if (before.workflow.state === "AWAITING_DECISION") await assertUntouched(before);
    const run = await store.applyEvent(id, { type: "request_repair", feedback });
    this.background(id, () => this.repair(id, feedback));
    return run;
  }

  /**
   * Third human checkpoint (D-013): only when the developer asks, after the run is finished, commit exactly the
   * changed files and push the branch. The PR itself is created by the developer on GitHub's page.
   */
  async publish(id: string): Promise<RunRecord> {
    const { store } = this.deps;
    return store.withRunLock(id, async (run) => {
      if (run.workflow.state !== "COMPLETED") throw new PublishError("only a completed run can be pushed");
      if (run.pullRequest) throw new PublishError(`already pushed to ${run.pullRequest.remote} as ${run.pullRequest.branch}`);
      const impl = run.implementation;
      if (!impl || impl.files.length === 0) throw new PublishError("this run has no changes to push");
      await assertUntouched(run);

      const git = await Git.open(run.workspaceRoot);
      const remoteUrl = await git.remoteUrl("origin");
      if (!remoteUrl) throw new PublishError('the repository has no remote called "origin"; add one or push the branch yourself');

      const title = titleFromTicket(run.ticket);
      const body = pullRequestBody(run);
      const commit = await git.commitFiles(impl.files.map((f) => f.path), `${title}\n\n${body}`);
      await store.appendAudit(id, "tool_call", { stage: "publish", name: "git.commit", commit, files: impl.files.map((f) => f.path) });
      await git.pushBranch("origin", impl.branch);
      await store.appendAudit(id, "tool_call", { stage: "publish", name: "git.push", remote: "origin", branch: impl.branch });

      const github = parseGitHubRemote(remoteUrl);
      return {
        pullRequest: {
          remote: github ? `github.com/${github.owner}/${github.repo}` : "origin",
          branch: impl.branch,
          commit,
          compareUrl: github ? compareUrl(github, impl.baseBranch, impl.branch, title, body) : null,
          pushedAt: new Date().toISOString(),
        },
      };
    });
  }

  /**
   * Call once at startup, before accepting requests. Stages live in memory, so a run that was mid-stage when the
   * server stopped can never continue; mark it FAILED instead of showing it as active forever. Runs waiting for
   * the developer are untouched: they can still be decided. Returns the ids that were marked.
   */
  async failInterruptedRuns(): Promise<string[]> {
    const failed: string[] = [];
    for (const { id, workflow } of await this.deps.store.list()) {
      if (TERMINAL_STATES.has(workflow.state) || WAITING_STATES.has(workflow.state)) continue;
      const error = `Interrupted: the server stopped while this run was in ${workflow.state}. Start a new run.`;
      try {
        await this.deps.store.patch(id, { progress: "Failed" });
        await this.deps.store.applyEvent(id, { type: "fail", error });
        failed.push(id);
      } catch (err) {
        console.error(`run ${id}: could not be marked as interrupted:`, err);
      }
    }
    return failed;
  }

  /** Resolves when the run's current background stage has finished (used by tests and graceful shutdown). */
  async idle(id: string): Promise<void> {
    await this.tasks.get(id);
  }

  private async explore(id: string): Promise<void> {
    const { store } = this.deps;
    let run = await store.get(id);
    if (run.workflow.state === "CREATED") run = await store.applyEvent(id, { type: "start" });
    await store.patch(id, { progress: "Exploring the repository and planning…" });

    const guard = await WorkspaceGuard.create(run.workspaceRoot);
    const result = await explorePlan({
      llm: this.deps.llmFor(run.mode),
      fs: new FsTools(guard),
      guard,
      ticket: run.ticket,
      allowedCommandIds: this.commandIds,
      feedback: run.feedback,
      ...(run.plan ? { previousPlan: run.plan } : {}),
      audit: this.auditor(id),
    });
    await store.patch(id, { plan: result.plan, planWarnings: result.validation.warnings, progress: "Plan ready" });
    await store.applyEvent(id, { type: "plan_produced" });
    await store.applyEvent(id, { type: "plan_validated" });
    await store.patch(id, { progress: "Waiting for your approval" });
  }

  private async implementAndFinish(id: string): Promise<void> {
    const { store } = this.deps;
    const run = await store.get(id);
    const plan = run.plan;
    if (!plan) throw new Error("approved run has no plan");
    const guard = await WorkspaceGuard.create(run.workspaceRoot);
    const llm = this.deps.llmFor(run.mode);
    const audit = this.auditor(id);

    // 1. Dedicated branch. Re-check cleanliness: the developer may have edited files while reviewing the plan.
    const git = await Git.open(guard.root);
    if (!(await git.isClean())) throw new WorkspaceError("workspace changed since the run started and is not clean");
    const baseBranch = await git.currentBranch();
    const baseCommit = await git.headCommit();
    let branch = `navigator/${id.slice(0, 8)}`;
    if (await git.branchExists(branch)) branch = `${branch}-${Date.now()}`;
    await git.createBranch(branch);
    await store.appendAudit(id, "tool_call", { stage: "implement", name: "git.createBranch", branch, baseBranch, baseCommit });

    // 2. Implement (writes only approved files).
    await store.patch(id, { progress: `Implementing on branch ${branch}…` });
    const implemented = await implementPlan({ llm, fs: new FsTools(guard), guard, ticket: run.ticket, plan, audit });
    const { diff, stat: diffStat } = await git.diffAgainstHead(implemented.files.map((f) => f.path));
    await store.patch(id, {
      implementation: {
        branch,
        baseBranch,
        baseCommit,
        files: implemented.files,
        untouchedApprovedFiles: implemented.untouchedApprovedFiles,
        notes: implemented.notes,
        diff,
        diffStat,
      },
    });
    await store.applyEvent(id, { type: "implemented" });
    await this.verifyAndReview(id, guard);
  }

  /** Second attempt on the same branch, with the same write scope, followed by the same tests and a fresh review. */
  private async repair(id: string, feedback: string): Promise<void> {
    const { store } = this.deps;
    const run = await store.get(id);
    const { plan, implementation: first, verification, review } = run;
    if (!plan || !first || !verification || !review) throw new Error("repair requested for a run without a first attempt");
    await store.patch(id, {
      progress: `Repairing on branch ${first.branch}…`,
      previousAttempts: [
        ...(run.previousAttempts ?? []),
        { implementation: first, verification, review, attention: run.attention ?? [], feedback },
      ],
      verification: undefined,
      review: undefined,
      attention: undefined,
    });

    const guard = await WorkspaceGuard.create(run.workspaceRoot);
    const repaired = await implementPlan({
      llm: this.deps.llmFor(run.mode),
      fs: new FsTools(guard),
      guard,
      ticket: run.ticket,
      plan,
      audit: this.auditor(id),
      repair: { files: first.files, diff: first.diff, verification, review, feedback },
    });

    const files = [...first.files, ...repaired.files.filter((f) => !first.files.some((g) => samePath(f.path, g.path)))];
    const git = await Git.open(guard.root);
    const { diff, stat: diffStat } = await git.diffAgainstHead(files.map((f) => f.path));
    await store.patch(id, {
      implementation: {
        ...first,
        files,
        untouchedApprovedFiles: plan.changes.map((c) => c.path).filter((p) => !files.some((f) => samePath(f.path, p))),
        notes: repaired.notes,
        diff,
        diffStat,
      },
    });
    await store.applyEvent(id, { type: "implemented" });
    await this.verifyAndReview(id, guard);
  }

  /** Shared by the first attempt and the repair. Ends in COMPLETED, or in AWAITING_DECISION if there are problems. */
  private async verifyAndReview(id: string, guard: WorkspaceGuard): Promise<void> {
    const { store } = this.deps;
    const run = await store.get(id);
    const { plan, implementation } = run;
    if (!plan || !implementation) throw new Error("run has nothing to verify");

    // 3. Verify with real commands.
    await store.patch(id, { progress: "Running verification commands…" });
    const verification = await runVerification(plan.testStrategy.commandIds, this.runner, guard, (r) =>
      store.appendAudit(id, "command", {
        commandId: r.commandId,
        display: r.display,
        exitCode: r.exitCode,
        timedOut: r.timedOut,
        durationMs: r.durationMs,
      }),
    );
    await store.patch(id, { verification });
    await store.applyEvent(id, { type: "verified" });

    // 4. Independent review in a fresh conversation.
    await store.patch(id, { progress: "Independent review…" });
    const { review } = await reviewChange({
      llm: this.deps.llmFor(run.mode),
      ticket: run.ticket,
      plan,
      diff: implementation.diff,
      verification,
      audit: this.auditor(id),
    });

    // 5. Code decides whether the result is good enough to finish; otherwise the developer does.
    const reasons = attentionReasons(verification, review);
    if (reasons.length > 0) {
      await store.patch(id, { review, attention: reasons, progress: "Waiting for your decision" });
      await store.applyEvent(id, { type: "review_flagged", reasons });
      return;
    }
    await store.patch(id, { review });
    await this.writeReport(id);
    await store.applyEvent(id, { type: "reviewed" });
  }

  /** Deterministic report from recorded facts. */
  private async writeReport(id: string): Promise<RunRecord> {
    const { store } = this.deps;
    const report = buildReport(await store.get(id), await store.readAudit(id));
    return store.patch(id, { report, progress: "Done" });
  }

  private auditor(id: string): AuditFn {
    return (kind, data) => this.deps.store.appendAudit(id, kind, data);
  }

  /** Runs a stage in the background. Any error moves the run to FAILED with the message; it is never swallowed. */
  private background(id: string, stage: () => Promise<void>): void {
    const task = stage().catch(async (err: unknown) => {
      const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      try {
        await this.deps.store.patch(id, { progress: "Failed" });
        await this.deps.store.applyEvent(id, { type: "fail", error: message });
      } catch (recordErr) {
        console.error(`run ${id}: failed (${message}) and the failure could not be recorded:`, recordErr);
      }
    });
    this.tasks.set(id, task);
  }
}

async function openWorkspace(root: string): Promise<WorkspaceGuard> {
  const info = await stat(root).catch(() => undefined);
  if (!info?.isDirectory()) throw new WorkspaceError(`workspace folder not found: ${root}`);
  return WorkspaceGuard.create(root);
}

function samePath(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** A repair edits exactly what was tested and reviewed, so the developer's own later edits are never overwritten. */
async function assertUntouched(run: RunRecord): Promise<void> {
  const impl = run.implementation;
  if (!impl) throw new Error("run has no implementation");
  const changed = new WorkspaceError(
    `the repository changed since the review. Switch to ${impl.branch} and undo the later edits, or accept the change as is`,
  );
  const git = await Git.open(run.workspaceRoot);
  try {
    if ((await git.currentBranch()) !== impl.branch || (await git.headCommit()) !== impl.baseCommit) throw changed;
    if ((await git.diffAgainstHead(impl.files.map((f) => f.path))).diff !== impl.diff) throw changed;
  } catch (err) {
    if (err instanceof GitError) throw changed; // e.g. a file or the branch was deleted
    throw err;
  }
}

/** PR description built from recorded facts only (like the report): nothing here is new AI output. */
function pullRequestBody(run: RunRecord): string {
  const lines = [`Made with AI Codebase Navigator, run ${run.id.slice(0, 8)} (${run.mode === "claude" ? run.model ?? "Claude" : "demo, scripted"}).`, ""];
  if (run.plan) lines.push("## Summary", cleanText(run.plan.summary), "");
  lines.push("## Tests");
  for (const r of run.verification ?? []) lines.push(`- \`${r.display}\`: ${r.timedOut ? "timed out" : r.exitCode === 0 ? "passed" : `failed (exit ${r.exitCode})`}`);
  if ((run.verification ?? []).length === 0) lines.push("- No verification commands ran.");
  if (run.review) lines.push("", `## AI review: ${run.review.verdict.replace("_", " ")}`, cleanText(run.review.summary));
  const open = [...(run.attention ?? []).map((a) => `Accepted as is by the developer: ${a}`), ...(run.review?.unresolved ?? [])];
  if (open.length > 0) lines.push("", "## Unresolved", ...open.map((u) => `- ${cleanText(u)}`));
  lines.push("", "The plan was approved by a developer before any file was changed.");
  return lines.join("\n");
}
