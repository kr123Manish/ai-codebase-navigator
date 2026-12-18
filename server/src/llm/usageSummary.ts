import { z } from "zod";
import type { AuditEntry } from "../store/runStore.js";

interface Price {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

/**
 * USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-17).
 * Cache writes are the 5-minute rate, the only one this app uses. Models missing here show an unknown cost, not $0.
 */
const PRICES: Readonly<Record<string, Price>> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
};

export interface StageUsage {
  stage: string;
  calls: number;
  /** All input tokens, including cached ones. */
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  /** null when a model's price is unknown. An estimate: the Claude Console has the billed amount. */
  costUsd: number | null;
}

export interface UsageSummary {
  stages: StageUsage[];
  total: Omit<StageUsage, "stage">;
}

const tokens = z.number().nullish().transform((n) => n ?? 0);
const LlmCall = z.object({
  stage: z.string(),
  model: z.string(),
  durationMs: z.number(),
  usage: z.object({
    input_tokens: tokens,
    output_tokens: tokens,
    cache_creation_input_tokens: tokens,
    cache_read_input_tokens: tokens,
  }),
});
const Command = z.object({ durationMs: z.number() });

/** Adds up tokens, time and estimated cost per stage from the audit log, in the order the stages first ran. */
export function summariseUsage(audit: readonly AuditEntry[]): UsageSummary {
  const stages = new Map<string, StageUsage>();
  const total = { calls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0, costUsd: 0 as number | null };

  const add = (stage: string, input: number, output: number, durationMs: number, costUsd: number | null) => {
    const row = stages.get(stage) ?? { stage, calls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0, costUsd: 0 };
    stages.set(stage, row);
    for (const target of [row, total]) {
      target.calls += 1;
      target.inputTokens += input;
      target.outputTokens += output;
      target.durationMs += durationMs;
      target.costUsd = target.costUsd === null || costUsd === null ? null : target.costUsd + costUsd;
    }
  };

  for (const entry of audit) {
    if (entry.kind === "llm_call") {
      const { stage, model, durationMs, usage: u } = LlmCall.parse(entry.data);
      const p = PRICES[model];
      const cost = p
        ? (u.input_tokens * p.input +
            u.output_tokens * p.output +
            u.cache_creation_input_tokens * p.cacheWrite +
            u.cache_read_input_tokens * p.cacheRead) /
          1_000_000
        : null;
      const input = u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens;
      add(stage, input, u.output_tokens, durationMs, cost);
    } else if (entry.kind === "command") {
      add("tests", 0, 0, Command.parse(entry.data).durationMs, 0);
    }
  }
  return { stages: [...stages.values()], total };
}
