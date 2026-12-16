/** Client for the navigator REST API. Types mirror the server's JSON (kept minimal on purpose). */

export type State =
  | "CREATED"
  | "EXPLORING"
  | "PLAN_READY"
  | "AWAITING_APPROVAL"
  | "IMPLEMENTING"
  | "VERIFYING"
  | "REVIEWING"
  | "COMPLETED"
  | "FAILED";

export type Mode = "demo" | "claude";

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

export interface Run {
  id: string;
  createdAt: string;
  ticket: string;
  workspaceRoot: string;
  mode: Mode;
  model?: string;
  workflow: { state: State; replanCount: number };
  history: { at: string; event: string; from: State; to: State }[];
  feedback: string[];
  lastError?: string;
  progress?: string;
  plan?: Plan;
  planWarnings?: string[];
  implementation?: {
    branch: string;
    baseBranch: string;
    files: { path: string; created: boolean }[];
    notes: string;
    diff: string;
    diffStat: string;
  };
  verification?: CommandResult[];
  review?: Review;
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

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
  if (!res.ok) throw new Error([body.error ?? `HTTP ${res.status}`, ...(body.issues ?? [])].join(": "));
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
  createRun: (body: { ticket: string; workspaceRoot: string; mode: Mode }) => request<Run>("/api/runs", json(body)),
  approve: (id: string) => request<Run>(`/api/runs/${id}/approve`, json({})),
  reject: (id: string, feedback: string) => request<Run>(`/api/runs/${id}/reject`, json({ feedback })),
};
