import { describe, expect, it } from "vitest";
import { summariseUsage } from "../../src/llm/usageSummary.js";
import type { AuditEntry } from "../../src/store/runStore.js";

const entry = (kind: AuditEntry["kind"], data: unknown): AuditEntry => ({ at: "", runId: "", kind, data });
const call = (stage: string, model: string, usage: Record<string, number | null>, durationMs = 1000) =>
  entry("llm_call", { stage, model, durationMs, usage });

describe("summariseUsage", () => {
  it("adds up tokens, time and cost per stage, pricing cached tokens separately", () => {
    const M = 1_000_000;
    const s = summariseUsage([
      call("explore", "claude-opus-5-5", { input_tokens: M, output_tokens: M, cache_creation_input_tokens: M, cache_read_input_tokens: M }),
      call("explore", "claude-opus-5-5", { input_tokens: M, output_tokens: 0, cache_creation_input_tokens: null, cache_read_input_tokens: null }),
      entry("command", { durationMs: 500 }),
      entry("tool_call", { name: "read_file" }),
    ]);
    expect(s.stages.map((r) => r.stage)).toEqual(["explore", "tests"]);
    expect(s.stages[0]).toMatchObject({ calls: 2, inputTokens: 4 * M, outputTokens: M, durationMs: 2000 });
    expect(s.stages[0]?.costUsd).toBeCloseTo(4 + 20 + 5 + 0.2 + 4);
    expect(s.total.costUsd).toBeCloseTo(33.2);
    expect(s.total.durationMs).toBe(2500);
  });

  it("reports an unknown cost, not zero, for a model without a known price", () => {
    const s = summariseUsage([call("review", "some-other-model", { input_tokens: 10, output_tokens: 10 })]);
    expect(s.stages[0]?.costUsd).toBeNull();
    expect(s.total.costUsd).toBeNull();
  });
});
