import { describe, expect, it } from "vitest";
import {
  INITIAL_SNAPSHOT,
  IllegalTransitionError,
  WORKFLOW_STATES,
  allowedEvents,
  transition,
  type WorkflowEvent,
  type WorkflowSnapshot,
  type WorkflowState,
} from "../../src/workflow/stateMachine.js";

function run(events: WorkflowEvent[], start: WorkflowSnapshot = INITIAL_SNAPSHOT): WorkflowSnapshot {
  return events.reduce((snap, e) => transition(snap, e), start);
}

const toApproval: WorkflowEvent[] = [{ type: "start" }, { type: "plan_produced" }, { type: "plan_validated" }];

describe("stateMachine: happy path", () => {
  it("goes from CREATED to COMPLETED", () => {
    const end = run([
      ...toApproval,
      { type: "approve" },
      { type: "implemented" },
      { type: "verified" },
      { type: "reviewed" },
    ]);
    expect(end).toEqual({ state: "COMPLETED", replanCount: 0 });
  });

  it("does not mutate the input snapshot", () => {
    const snap = { ...INITIAL_SNAPSHOT };
    transition(snap, { type: "start" });
    expect(snap).toEqual(INITIAL_SNAPSHOT);
  });
});

describe("stateMachine: approval gate", () => {
  const notAwaiting = WORKFLOW_STATES.filter((s) => s !== "AWAITING_APPROVAL" && s !== "COMPLETED" && s !== "FAILED");

  it.each(notAwaiting)("rejects approve in %s", (state) => {
    expect(() => transition({ state, replanCount: 0 }, { type: "approve" })).toThrow(IllegalTransitionError);
  });

  it("cannot skip approval: implementing events are illegal while awaiting approval", () => {
    const awaiting = run(toApproval);
    for (const type of ["implemented", "verified", "reviewed"] as const) {
      expect(() => transition(awaiting, { type })).toThrow(IllegalTransitionError);
    }
  });

  it("cannot jump from exploring straight to implementation", () => {
    const exploring = run([{ type: "start" }]);
    expect(() => transition(exploring, { type: "implemented" })).toThrow(IllegalTransitionError);
  });
});

describe("stateMachine: rejection and re-plan limits", () => {
  it("reject with feedback goes back to EXPLORING and counts a re-plan", () => {
    const end = run([...toApproval, { type: "reject", feedback: "also update the tests" }]);
    expect(end).toEqual({ state: "EXPLORING", replanCount: 1 });
  });

  it("reject without feedback is illegal", () => {
    expect(() => transition(run(toApproval), { type: "reject", feedback: "   " })).toThrow(/needs feedback/);
  });

  it("an invalid plan also loops back and counts", () => {
    const end = run([{ type: "start" }, { type: "plan_produced" }, { type: "plan_invalid", reason: "unknown file" }]);
    expect(end).toEqual({ state: "EXPLORING", replanCount: 1 });
  });

  it("stops looping at the re-plan limit", () => {
    const atLimit: WorkflowSnapshot = { state: "AWAITING_APPROVAL", replanCount: 3 };
    expect(() => transition(atLimit, { type: "reject", feedback: "again" })).toThrow(/re-plan limit/);
    expect(() =>
      transition({ state: "AWAITING_APPROVAL", replanCount: 1 }, { type: "reject", feedback: "x" }, { maxReplans: 1 }),
    ).toThrow(/re-plan limit of 1/);
  });
});

describe("stateMachine: decision after a flagged review", () => {
  const flagged = run([
    ...toApproval,
    { type: "approve" },
    { type: "implemented" },
    { type: "verified" },
    { type: "review_flagged", reasons: ["npm test failed"] },
  ]);

  it("waits for the developer, who can accept the change as is", () => {
    expect(flagged.state).toBe("AWAITING_DECISION");
    expect(transition(flagged, { type: "accept_as_is" }).state).toBe("COMPLETED");
  });

  it("cannot complete without a decision", () => {
    for (const type of ["reviewed", "implemented", "verified", "approve"] as const) {
      expect(() => transition(flagged, { type })).toThrow(IllegalTransitionError);
    }
  });

  it("allows exactly one repair, which goes through tests and review again", () => {
    const repairing = transition(flagged, { type: "request_repair", feedback: "" });
    expect(repairing).toEqual({ state: "IMPLEMENTING", replanCount: 0, repairCount: 1 });
    const again = run([{ type: "implemented" }, { type: "verified" }, { type: "review_flagged", reasons: ["x"] }], repairing);
    expect(() => transition(again, { type: "request_repair", feedback: "" })).toThrow(/repair limit of 1/);
    expect(allowedEvents(flagged.state, flagged.repairCount)).toEqual(["accept_as_is", "request_repair", "fail"]);
    expect(allowedEvents(again.state, again.repairCount)).toEqual(["accept_as_is", "fail"]);
  });

  it("does not let a run skip the plan approval by asking for a repair", () => {
    expect(() => transition(run(toApproval), { type: "request_repair", feedback: "" })).toThrow(IllegalTransitionError);
  });
});

describe("stateMachine: failure and terminal states", () => {
  const nonTerminal: WorkflowState[] = WORKFLOW_STATES.filter((s) => s !== "COMPLETED" && s !== "FAILED");

  it.each(nonTerminal)("fail is allowed from %s", (state) => {
    expect(transition({ state, replanCount: 2 }, { type: "fail", error: "boom" })).toEqual({
      state: "FAILED",
      replanCount: 2,
    });
  });

  it.each(["COMPLETED", "FAILED"] as const)("nothing is allowed from %s", (state) => {
    expect(() => transition({ state, replanCount: 0 }, { type: "fail", error: "x" })).toThrow(/run is finished/);
    expect(() => transition({ state, replanCount: 0 }, { type: "start" })).toThrow(IllegalTransitionError);
    expect(allowedEvents(state)).toEqual([]);
  });

  it("allowedEvents lists what the UI may offer", () => {
    expect(allowedEvents("AWAITING_APPROVAL")).toEqual(["approve", "reject", "fail"]);
  });
});
