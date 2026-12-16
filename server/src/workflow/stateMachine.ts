/**
 * Deterministic workflow state machine. Pure functions only: no I/O, no clock, no LLM.
 *
 * This is where the human-approval gate is enforced: the only way into IMPLEMENTING is an
 * "approve" event while AWAITING_APPROVAL. Nothing the LLM outputs can produce that event;
 * it comes only from the approve API route.
 */

export const WORKFLOW_STATES = [
  "CREATED",
  "EXPLORING",
  "PLAN_READY",
  "AWAITING_APPROVAL",
  "IMPLEMENTING",
  "VERIFYING",
  "REVIEWING",
  "COMPLETED",
  "FAILED",
] as const;

export type WorkflowState = (typeof WORKFLOW_STATES)[number];

export const TERMINAL_STATES: ReadonlySet<WorkflowState> = new Set(["COMPLETED", "FAILED"]);

/** Tagged union: `type` says which event it is, and TypeScript knows which extra fields exist. */
export type WorkflowEvent =
  | { type: "start" }
  | { type: "plan_produced" }
  | { type: "plan_validated" }
  | { type: "plan_invalid"; reason: string }
  | { type: "approve" }
  | { type: "reject"; feedback: string }
  | { type: "implemented" }
  | { type: "verified" }
  | { type: "reviewed" }
  | { type: "fail"; error: string };

export type WorkflowEventType = WorkflowEvent["type"];

export interface WorkflowSnapshot {
  state: WorkflowState;
  /** How many times the run went back to EXPLORING (rejections + invalid plans). */
  replanCount: number;
}

export const DEFAULT_MAX_REPLANS = 3;

export const INITIAL_SNAPSHOT: WorkflowSnapshot = { state: "CREATED", replanCount: 0 };

export class IllegalTransitionError extends Error {
  override readonly name = "IllegalTransitionError";
  constructor(
    readonly from: WorkflowState,
    readonly eventType: WorkflowEventType,
    detail?: string,
  ) {
    super(`illegal transition: event "${eventType}" in state ${from}${detail ? ` (${detail})` : ""}`);
  }
}

/** Happy-path and loop-back transitions. "fail" is handled separately (allowed from any non-terminal state). */
const TRANSITIONS: Readonly<Partial<Record<WorkflowState, Partial<Record<WorkflowEventType, WorkflowState>>>>> = {
  CREATED: { start: "EXPLORING" },
  EXPLORING: { plan_produced: "PLAN_READY" },
  PLAN_READY: { plan_validated: "AWAITING_APPROVAL", plan_invalid: "EXPLORING" },
  AWAITING_APPROVAL: { approve: "IMPLEMENTING", reject: "EXPLORING" },
  IMPLEMENTING: { implemented: "VERIFYING" },
  VERIFYING: { verified: "REVIEWING" },
  REVIEWING: { reviewed: "COMPLETED" },
};

/** Returns the next snapshot, or throws IllegalTransitionError. Never mutates its input. */
export function transition(
  current: WorkflowSnapshot,
  event: WorkflowEvent,
  options: { maxReplans?: number } = {},
): WorkflowSnapshot {
  const maxReplans = options.maxReplans ?? DEFAULT_MAX_REPLANS;
  const from = current.state;

  if (TERMINAL_STATES.has(from)) {
    throw new IllegalTransitionError(from, event.type, "run is finished");
  }
  if (event.type === "fail") {
    return { ...current, state: "FAILED" };
  }

  const to = TRANSITIONS[from]?.[event.type];
  if (to === undefined) throw new IllegalTransitionError(from, event.type);

  if (event.type === "reject" && event.feedback.trim() === "") {
    throw new IllegalTransitionError(from, event.type, "rejection needs feedback so the re-plan can use it");
  }

  const loopsBack = to === "EXPLORING" && from !== "CREATED";
  if (loopsBack) {
    if (current.replanCount >= maxReplans) {
      throw new IllegalTransitionError(from, event.type, `re-plan limit of ${maxReplans} reached`);
    }
    return { state: to, replanCount: current.replanCount + 1 };
  }
  return { ...current, state: to };
}

/** Event types accepted in a state; used by the API and UI to show what can happen next. */
export function allowedEvents(state: WorkflowState): WorkflowEventType[] {
  if (TERMINAL_STATES.has(state)) return [];
  return [...(Object.keys(TRANSITIONS[state] ?? {}) as WorkflowEventType[]), "fail"];
}
