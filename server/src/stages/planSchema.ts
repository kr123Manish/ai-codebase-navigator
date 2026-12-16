import { z } from "zod";
import type { LLMTool } from "../llm/llmClient.js";

const text = (max: number) => z.string().trim().min(1).max(max);
const list = (max: number, itemMax = 500) => z.array(text(itemMax)).max(max);

export const PlannedChangeSchema = z.strictObject({
  path: text(300).describe("Workspace-relative path, forward slashes"),
  action: z.enum(["modify", "create"]),
  description: text(2000).describe("What will change in this file and why"),
});

/**
 * The implementation plan the model must submit. Validated twice: shape here (zod), then facts in planValidator
 * (files exist, inside workspace, not denied, commands allowlisted).
 */
export const PlanSchema = z.strictObject({
  summary: text(2000).describe("One-paragraph summary of the requirement and the approach"),
  goals: list(20),
  acceptanceCriteria: list(30),
  relevantFiles: z
    .array(z.strictObject({ path: text(300), reason: text(500) }))
    .max(40)
    .describe("Existing files that matter for this change, including ones you will not edit"),
  existingPatterns: list(20).describe("Conventions in this codebase the change must follow"),
  changes: z.array(PlannedChangeSchema).min(1).max(30),
  assumptions: list(20),
  openQuestions: list(20).describe("Ambiguities a human should resolve"),
  risks: list(20),
  testStrategy: z.strictObject({
    commandIds: z.array(text(100)).max(10).describe("Ids of allowed verification commands to run"),
    newOrUpdatedTests: list(20),
  }),
});

export type Plan = z.infer<typeof PlanSchema>;
export type PlannedChange = z.infer<typeof PlannedChangeSchema>;

/** JSON Schema for the submit_plan tool, generated from the zod schema so the two cannot drift apart. */
export function planToolInputSchema(): LLMTool["input_schema"] {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(PlanSchema) as Record<string, unknown>;
  return schema as LLMTool["input_schema"];
}
