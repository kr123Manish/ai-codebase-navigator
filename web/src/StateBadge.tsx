import type { State } from "./api.js";

const LABELS: Record<State, string> = {
  CREATED: "created",
  EXPLORING: "exploring",
  PLAN_READY: "plan ready",
  AWAITING_APPROVAL: "needs approval",
  IMPLEMENTING: "implementing",
  VERIFYING: "testing",
  REVIEWING: "reviewing",
  AWAITING_DECISION: "needs decision",
  COMPLETED: "completed",
  FAILED: "failed",
};

export function StateBadge({ state }: { state: State }) {
  return <span className={`badge badge-${state.toLowerCase()}`}>{LABELS[state]}</span>;
}
