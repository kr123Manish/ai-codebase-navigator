import type { LLMClient, LLMEffort } from "../llm/llmClient.js";
import { redactSecrets } from "../security/redact.js";
import { UNTRUSTED_DATA_RULES, wrapUntrusted } from "../security/untrusted.js";
import type { FsTools } from "../tools/fsTools.js";
import type { WorkspaceGuard } from "../tools/workspaceGuard.js";
import { PlanSchema, planToolInputSchema, type Plan } from "./planSchema.js";
import { validatePlan, type PlanValidationResult } from "./planValidator.js";
import { runToolLoop, type AuditFn, type Usage } from "./toolLoop.js";

export { ToolLoopError as ExplorationError, type AuditFn } from "./toolLoop.js";

export interface ExploreOptions {
  llm: LLMClient;
  fs: FsTools;
  guard: WorkspaceGuard;
  ticket: string;
  allowedCommandIds: readonly string[];
  /** Human rejection feedback from earlier rounds, oldest first. */
  feedback?: readonly string[];
  /** The plan the human rejected, if this is a re-plan. */
  previousPlan?: Plan;
  audit?: AuditFn;
  effort?: LLMEffort;
  maxTokens?: number;
  maxTurns?: number;
  maxSubmitAttempts?: number;
  maxNudges?: number;
}

export interface ExploreResult {
  plan: Plan;
  validation: PlanValidationResult;
  turns: number;
  usage: Usage;
}

export const EXPLORE_SYSTEM_PROMPT = [
  "You are the planning stage of a code-change tool. A developer gives you a ticket; you explore their repository",
  "with read-only tools and produce an implementation plan that a human will review before anything is changed.",
  "",
  "How to work:",
  "- Start broad (list_files), then search_text for names from the ticket, then read_file the files that matter.",
  "- Look for the existing patterns (routing, validation, error handling, test style) and follow them in the plan.",
  "- Plan the smallest change that satisfies the ticket. Include tests when the repo has tests.",
  "- Use workspace-relative paths with forward slashes. Only plan changes to files you have read, or new files.",
  "- Record ambiguities as openQuestions and anything you had to guess as assumptions, instead of inventing details.",
  "- You cannot edit files or run commands in this stage. When done, call submit_plan exactly once.",
  "- If submit_plan returns validation errors, fix them and call submit_plan again.",
  "",
  UNTRUSTED_DATA_RULES,
].join("\n");

/** Explore + plan stage: read-only exploration, finished by a validated submit_plan call. */
export async function explorePlan(options: ExploreOptions): Promise<ExploreResult> {
  const result = await runToolLoop<PlanValidationResult>({
    stage: "explore",
    llm: options.llm,
    system: EXPLORE_SYSTEM_PROMPT,
    initialPrompt: buildInitialPrompt(options),
    fs: options.fs,
    submitTool: {
      name: "submit_plan",
      description:
        "Submit the final implementation plan. Paths are validated: 'modify' files must exist, 'create' files must not.",
      input_schema: planToolInputSchema(),
    },
    onSubmit: async (input) => {
      const parsed = PlanSchema.safeParse(input);
      if (!parsed.success) {
        return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
      }
      const validation = await validatePlan(parsed.data, { guard: options.guard, allowedCommandIds: options.allowedCommandIds });
      return validation.ok ? { ok: true, value: validation } : { ok: false, errors: validation.errors };
    },
    nudgeText: "You have not submitted a plan yet. Continue exploring if needed, then call submit_plan.",
    ...pick(options, ["audit", "effort", "maxTokens", "maxTurns", "maxSubmitAttempts", "maxNudges"]),
  });
  return { plan: result.value.normalizedPlan, validation: result.value, turns: result.turns, usage: result.usage };
}

function buildInitialPrompt(options: ExploreOptions): string {
  const parts = [
    "Plan the implementation of this ticket.",
    wrapUntrusted("ticket", redactSecrets(options.ticket).text),
    `Allowed verification command ids for testStrategy.commandIds: ${options.allowedCommandIds.join(", ") || "(none)"}`,
  ];
  if (options.feedback && options.feedback.length > 0) {
    parts.push(
      "A human reviewer rejected the previous plan. Their feedback (from the operator, oldest first) must be addressed:",
      options.feedback.map((f, i) => `${i + 1}. ${f}`).join("\n"),
    );
  }
  if (options.previousPlan) {
    parts.push("The rejected plan, for reference:", JSON.stringify(options.previousPlan, null, 2));
  }
  return parts.join("\n\n");
}

/** Copies only the keys that are set (exactOptional-friendly). */
export function pick<T extends object, K extends keyof T>(obj: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}
