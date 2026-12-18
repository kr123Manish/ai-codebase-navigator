import { describe, expect, it } from "vitest";
import type { CommandResult } from "../../src/tools/commandRunner.js";
import { attentionReasons } from "../../src/workflow/attention.js";

const review = { verdict: "looks_good" as const, summary: "fine", acceptanceCriteria: [], findings: [], unresolved: [] };
const result = (extra: Partial<CommandResult> = {}): CommandResult => ({
  commandId: "test", display: "npm test", exitCode: 0, signal: null, timedOut: false, durationMs: 1,
  stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false, ...extra,
});

describe("attentionReasons", () => {
  it("is empty when tests pass and the reviewer is happy", () => {
    expect(attentionReasons([result()], review)).toEqual([]);
  });

  it.each([
    ["failed tests", [result({ exitCode: 1 })], /failed \(exit 1\)/],
    ["a timeout", [result({ exitCode: null, timedOut: true })], /timed out/],
    ["no verification at all", [], /No verification commands ran/],
  ])("flags %s even when the AI reviewer says looks_good", (_name, results, expected) => {
    const reasons = attentionReasons(results, review);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(expected);
  });

  it("flags review problems even when tests pass", () => {
    expect(attentionReasons([result()], { ...review, verdict: "blocking_issues" })[0]).toContain("blocking issues");
  });
});
