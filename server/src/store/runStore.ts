import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { PlanSchema } from "../stages/planSchema.js";
import { ReviewSchema } from "../stages/review.js";
import { renameWithRetry } from "./renameWithRetry.js";
import {
  INITIAL_SNAPSHOT,
  IllegalTransitionError,
  WORKFLOW_STATES,
  transition,
  type WorkflowEvent,
  type WorkflowSnapshot,
} from "../workflow/stateMachine.js";

/** zod schemas describe the shape once and give both runtime validation and the TypeScript type. */
const HistoryEntrySchema = z.object({
  at: z.string(),
  event: z.string(),
  from: z.enum(WORKFLOW_STATES),
  to: z.enum(WORKFLOW_STATES),
});

export const CommandResultSchema = z.object({
  commandId: z.string(),
  display: z.string(),
  exitCode: z.number().nullable(),
  signal: z.string().nullable(),
  timedOut: z.boolean(),
  durationMs: z.number(),
  stdout: z.string(),
  stderr: z.string(),
  stdoutTruncated: z.boolean(),
  stderrTruncated: z.boolean(),
});

export const ImplementationSchema = z.object({
  branch: z.string(),
  baseBranch: z.string(),
  baseCommit: z.string(),
  files: z.array(z.object({ path: z.string(), created: z.boolean() })),
  untouchedApprovedFiles: z.array(z.string()),
  notes: z.string(),
  diff: z.string(),
  diffStat: z.string(),
});

/** "demo_repair" is the demo whose scripted first attempt fails its tests, to show the repair round. */
export const RUN_MODES = ["demo", "demo_repair", "claude"] as const;
export type RunMode = (typeof RUN_MODES)[number];

const PreviousAttemptSchema = z.object({
  implementation: ImplementationSchema,
  verification: z.array(CommandResultSchema),
  review: ReviewSchema,
  attention: z.array(z.string()),
  /** The developer's instruction for the repair; may be empty. */
  feedback: z.string(),
});

export const RunRecordSchema = z.object({
  id: z.uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
  ticket: z.string(),
  workspaceRoot: z.string(),
  mode: z.enum(RUN_MODES).default("claude"),
  model: z.string().optional(),
  workflow: z.object({
    state: z.enum(WORKFLOW_STATES),
    replanCount: z.number().int().min(0),
    repairCount: z.number().int().min(0).optional(),
  }),
  history: z.array(HistoryEntrySchema),
  feedback: z.array(z.string()),
  lastError: z.string().optional(),
  /** Human-readable description of what the run is doing right now. */
  progress: z.string().optional(),
  plan: PlanSchema.optional(),
  planWarnings: z.array(z.string()).optional(),
  implementation: ImplementationSchema.optional(),
  verification: z.array(CommandResultSchema).optional(),
  review: ReviewSchema.optional(),
  /** Set once the change was committed and pushed for a pull request (D-013). */
  pullRequest: z
    .object({
      remote: z.string(),
      branch: z.string(),
      commit: z.string(),
      /** GitHub's "Open a pull request" page; null when the remote is not on GitHub. */
      compareUrl: z.string().nullable(),
      pushedAt: z.string(),
    })
    .optional(),
  /** Why the run stopped for a decision after review; set by code, not by the LLM. */
  attention: z.array(z.string()).optional(),
  /** Attempts replaced by a repair round, kept so the first failure stays visible. */
  previousAttempts: z.array(PreviousAttemptSchema).optional(),
  report: z.string().optional(),
});

export type RunRecord = z.infer<typeof RunRecordSchema>;
/** Fields stages may fill in after creation. Identity, workflow and history are owned by the store. */
export type RunPatch = Partial<
  Pick<
    RunRecord,
    | "progress"
    | "plan"
    | "planWarnings"
    | "implementation"
    | "verification"
    | "review"
    | "attention"
    | "previousAttempts"
    | "pullRequest"
    | "report"
    | "model"
  >
>;

export const AUDIT_KINDS = [
  "run_created",
  "transition",
  "transition_rejected",
  "llm_call",
  "tool_call",
  "command",
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export const AuditEntrySchema = z.object({
  at: z.string(),
  runId: z.uuid(),
  kind: z.enum(AUDIT_KINDS),
  data: z.unknown(),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export class RunNotFoundError extends Error {
  override readonly name = "RunNotFoundError";
  constructor(readonly runId: string) {
    super(`run not found: ${runId}`);
  }
}

export class InvalidRunIdError extends Error {
  override readonly name = "InvalidRunIdError";
  constructor(readonly runId: string) {
    super(`invalid run id: ${JSON.stringify(runId)}`);
  }
}

export class CorruptRunError extends Error {
  override readonly name = "CorruptRunError";
  constructor(
    readonly runId: string,
    detail: string,
  ) {
    super(`run ${runId} has an invalid run.json: ${detail}`);
  }
}

export interface RunStoreOptions {
  now?: () => Date;
  newId?: () => string;
  maxReplans?: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * JSON-file persistence (D-002): `<baseDir>/runs/<id>/run.json` plus an append-only `audit.jsonl`.
 *
 * - Run ids come from URLs, so they are checked against a strict UUID pattern before touching the disk.
 * - run.json is written to a temp file and renamed, so a crash never leaves a half-written file.
 * - Operations on the same run are serialised in-process, so concurrent API calls cannot interleave writes.
 *   Reads of run.json take the same lock: Windows refuses to rename over a file that is open, so a polling UI
 *   could otherwise make a save fail. Other programs can still hold the file, hence renameWithRetry (D-010).
 */
export class RunStore {
  private readonly runsDir: string;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly maxReplans: number | undefined;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(baseDir: string, options: RunStoreOptions = {}) {
    this.runsDir = path.join(path.resolve(baseDir), "runs");
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
    this.maxReplans = options.maxReplans;
  }

  async create(input: { ticket: string; workspaceRoot: string; mode?: RunMode; model?: string }): Promise<RunRecord> {
    const id = this.newId();
    const dir = this.runDir(id);
    const at = this.timestamp();
    const run: RunRecord = {
      id,
      createdAt: at,
      updatedAt: at,
      ticket: input.ticket,
      workspaceRoot: input.workspaceRoot,
      mode: input.mode ?? "claude",
      ...(input.model === undefined ? {} : { model: input.model }),
      workflow: { ...INITIAL_SNAPSHOT },
      history: [],
      feedback: [],
    };
    await mkdir(dir, { recursive: true });
    await this.writeRun(run);
    await this.appendAudit(id, "run_created", { workspaceRoot: input.workspaceRoot, ticketChars: input.ticket.length });
    return run;
  }

  async get(id: string): Promise<RunRecord> {
    return this.withLock(id, () => this.readRun(id));
  }

  /** Reads without taking the lock; for use inside withLock, where calling get() would wait for itself forever. */
  private async readRun(id: string): Promise<RunRecord> {
    const file = path.join(this.runDir(id), "run.json");
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new RunNotFoundError(id);
      throw err;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (err) {
      throw new CorruptRunError(id, (err as Error).message);
    }
    const parsed = RunRecordSchema.safeParse(json);
    if (!parsed.success) throw new CorruptRunError(id, parsed.error.message);
    return parsed.data;
  }

  /** Newest first. Skips directories that are not valid runs instead of failing the whole list. */
  async list(): Promise<RunRecord[]> {
    let names: string[];
    try {
      names = await readdir(this.runsDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const runs: RunRecord[] = [];
    for (const name of names.filter((n) => UUID_RE.test(n))) {
      try {
        runs.push(await this.get(name));
      } catch (err) {
        if (!(err instanceof CorruptRunError || err instanceof RunNotFoundError)) throw err;
      }
    }
    return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * Applies a workflow event: validates it with the state machine, saves the run, and audits the result.
   * An illegal event is audited as "transition_rejected" and re-thrown; the run is left unchanged.
   */
  async applyEvent(id: string, event: WorkflowEvent): Promise<RunRecord> {
    return this.withLock(id, async () => {
      const run = await this.readRun(id);
      const from = run.workflow.state;
      let next: WorkflowSnapshot;
      try {
        next = transition(run.workflow, event, this.maxReplans === undefined ? {} : { maxReplans: this.maxReplans });
      } catch (err) {
        if (err instanceof IllegalTransitionError) {
          await this.appendAudit(id, "transition_rejected", { from, event: event.type, reason: err.message });
        }
        throw err;
      }

      const at = this.timestamp();
      const updated: RunRecord = {
        ...run,
        updatedAt: at,
        workflow: next,
        history: [...run.history, { at, event: event.type, from, to: next.state }],
        feedback: event.type === "reject" ? [...run.feedback, event.feedback] : run.feedback,
        ...(event.type === "fail" ? { lastError: event.error } : {}),
      };
      await this.writeRun(updated);
      await this.appendAudit(id, "transition", { from, to: next.state, event });
      return updated;
    });
  }

  /** Updates stage output fields (never the workflow state, which only changes through applyEvent). */
  async patch(id: string, patch: RunPatch): Promise<RunRecord> {
    return this.withLock(id, async () => {
      const run = await this.readRun(id);
      const updated: RunRecord = { ...run, ...patch, updatedAt: this.timestamp() };
      await this.writeRun(updated);
      return updated;
    });
  }

  /** Runs `fn` with the current run under the run's lock and saves the patch it returns. */
  async withRunLock(id: string, fn: (run: RunRecord) => Promise<RunPatch>): Promise<RunRecord> {
    return this.withLock(id, async () => {
      const run = await this.readRun(id);
      const updated: RunRecord = { ...run, ...(await fn(run)), updatedAt: this.timestamp() };
      await this.writeRun(updated);
      return updated;
    });
  }

  async appendAudit(id: string, kind: AuditKind, data: unknown): Promise<void> {
    const entry: AuditEntry = { at: this.timestamp(), runId: this.checkId(id), kind, data };
    await appendFile(path.join(this.runDir(id), "audit.jsonl"), `${JSON.stringify(entry)}\n`, "utf8");
  }

  async readAudit(id: string): Promise<AuditEntry[]> {
    let raw: string;
    try {
      raw = await readFile(path.join(this.runDir(id), "audit.jsonl"), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new RunNotFoundError(id);
      throw err;
    }
    return raw
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => AuditEntrySchema.parse(JSON.parse(line)));
  }

  private async writeRun(run: RunRecord): Promise<void> {
    const dir = this.runDir(run.id);
    const tmp = path.join(dir, `run.json.${process.pid}.${Date.now()}.tmp`);
    try {
      await writeFile(tmp, `${JSON.stringify(run, null, 2)}\n`, "utf8");
      await renameWithRetry(tmp, path.join(dir, "run.json"));
    } catch (err) {
      // Best effort: the save error matters more than a leftover temp file.
      await rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  private runDir(id: string): string {
    return path.join(this.runsDir, this.checkId(id));
  }

  private checkId(id: string): string {
    if (!UUID_RE.test(id)) throw new InvalidRunIdError(id);
    return id.toLowerCase();
  }

  private timestamp(): string {
    return this.now().toISOString();
  }

  /** Runs `fn` after any earlier operation on the same run has finished. */
  private async withLock<T>(rawId: string, fn: () => Promise<T>): Promise<T> {
    const id = this.checkId(rawId); // normalised, so differently-cased ids share one lock
    const previous = this.locks.get(id) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(fn);
    this.locks.set(id, current);
    try {
      return await current;
    } finally {
      if (this.locks.get(id) === current) this.locks.delete(id);
    }
  }
}
