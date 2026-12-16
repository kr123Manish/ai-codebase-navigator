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
import { Git } from "../tools/git.js";
import { WorkspaceGuard } from "../tools/workspaceGuard.js";

export class WorkspaceError extends Error {
  override readonly name = "WorkspaceError";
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
    const { diff, stat: diffStat } = await git.diffAgainstHead();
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
    const { review } = await reviewChange({ llm, ticket: run.ticket, plan, diff, verification, audit });
    await store.patch(id, { review });

    // 5. Deterministic report from recorded facts.
    const final = await store.get(id);
    const report = buildReport(final, await store.readAudit(id));
    await store.patch(id, { report, progress: "Done" });
    await store.applyEvent(id, { type: "reviewed" });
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
