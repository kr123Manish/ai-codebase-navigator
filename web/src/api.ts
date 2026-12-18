/** Client for the navigator REST API. Types mirror the server's JSON (kept minimal on purpose). */

export type State =
  | "CREATED"
  | "EXPLORING"
  | "PLAN_READY"
  | "AWAITING_APPROVAL"
  | "IMPLEMENTING"
  | "VERIFYING"
  | "REVIEWING"
  | "AWAITING_DECISION"
  | "COMPLETED"
  | "FAILED";

export type Mode = "demo" | "demo_repair" | "claude";

export interface Plan {
  summary: string;
  goals: string[];
  acceptanceCriteria: string[];
  relevantFiles: { path: string; reason: string }[];
  existingPatterns: string[];
  changes: { path: string; action: "modify" | "create"; description: string }[];
  assumptions: string[];
  openQuestions: string[];
  risks: string[];
  testStrategy: { commandIds: string[]; newOrUpdatedTests: string[] };
}

export interface CommandResult {
  commandId: string;
  display: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
}

export interface Review {
  verdict: "looks_good" | "needs_changes" | "blocking_issues";
  summary: string;
  acceptanceCriteria: { criterion: string; status: "met" | "not_met" | "unclear"; evidence: string }[];
  findings: { severity: "high" | "medium" | "low"; file: string; message: string }[];
  unresolved: string[];
}

export interface Implementation {
  branch: string;
  baseBranch: string;
  files: { path: string; created: boolean }[];
  notes: string;
  diff: string;
  diffStat: string;
}

export interface Run {
  id: string;
  createdAt: string;
  ticket: string;
  workspaceRoot: string;
  mode: Mode;
  model?: string;
  workflow: { state: State; replanCount: number; repairCount?: number };
  history: { at: string; event: string; from: State; to: State }[];
  feedback: string[];
  lastError?: string;
  progress?: string;
  plan?: Plan;
  planWarnings?: string[];
  implementation?: Implementation;
  verification?: CommandResult[];
  review?: Review;
  pullRequest?: { remote: string; branch: string; commit: string; compareUrl: string | null; pushedAt: string };
  /** Why the run stopped for the developer's decision after review. */
  attention?: string[];
  previousAttempts?: {
    implementation: Implementation;
    verification: CommandResult[];
    review: Review;
    attention: string[];
    feedback: string;
  }[];
  report?: string;
  allowedEvents: string[];
}

export interface RunSummary {
  id: string;
  createdAt: string;
  state: State;
  mode: Mode;
  title: string;
}

export interface AuditEntry {
  at: string;
  kind: string;
  data: Record<string, unknown>;
}

export interface StageUsage {
  stage: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  costUsd: number | null;
}

export interface UsageSummary {
  stages: StageUsage[];
  total: Omit<StageUsage, "stage">;
}

/** The server answered with an error status (as opposed to not answering at all). */
export class ApiError extends Error {
  override readonly name = "ApiError";
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
  if (!res.ok) throw new ApiError(res.status, [body.error ?? `HTTP ${res.status}`, ...(body.issues ?? [])].join(": "));
  return body as T;
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  config: () => request<{ model: string; commandIds: string[] }>("/api/config"),
  setupDemo: () => request<{ workspaceRoot: string; ticket: string }>("/api/demo/setup", json({})),
  listRuns: () => request<RunSummary[]>("/api/runs"),
  getRun: (id: string) => request<Run>(`/api/runs/${id}`),
  getAudit: (id: string) => request<AuditEntry[]>(`/api/runs/${id}/audit`),
  getUsage: (id: string) => request<UsageSummary>(`/api/runs/${id}/usage`),
  accept: (id: string) => request<Run>(`/api/runs/${id}/accept`, json({})),
  repair: (id: string, feedback: string) => request<Run>(`/api/runs/${id}/repair`, json({ feedback })),
  publish: (id: string) => request<Run>(`/api/runs/${id}/publish`, json({})),
  createRun: (body: { ticket: string; workspaceRoot: string; mode: Mode }) => request<Run>("/api/runs", json(body)),
  approve: (id: string) => request<Run>(`/api/runs/${id}/approve`, json({})),
  reject: (id: string, feedback: string) => request<Run>(`/api/runs/${id}/reject`, json({ feedback })),
};
