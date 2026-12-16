import { z } from "zod";
import type { LLMClient, LLMEffort } from "../llm/llmClient.js";
import { redactSecrets } from "../security/redact.js";
import { UNTRUSTED_DATA_RULES, wrapUntrusted } from "../security/untrusted.js";
import { EditSchema, applyWrites, prepareEdits } from "../tools/editApplier.js";
import type { FsTools } from "../tools/fsTools.js";
import type { WorkspaceGuard } from "../tools/workspaceGuard.js";
import { pick } from "./explorePlan.js";
import type { Plan } from "./planSchema.js";
import { runToolLoop, type AuditFn, type Usage } from "./toolLoop.js";

export const SubmitEditsSchema = z.strictObject({
  edits: z.array(EditSchema).min(1).max(50),
  notes: z.string().max(4000).describe("Short explanation of the change for the developer"),
});

export interface ImplementOptions {
  llm: LLMClient;
  fs: FsTools;
  guard: WorkspaceGuard;
  ticket: string;
  plan: Plan;
  audit?: AuditFn;
  effort?: LLMEffort;
  maxTurns?: number;
  maxSubmitAttempts?: number;
}

export interface ImplementResult {
  files: { path: string; created: boolean }[];
  untouchedApprovedFiles: string[];
  notes: string;
  turns: number;
  usage: Usage;
}

export const IMPLEMENT_SYSTEM_PROMPT = [
  "You are the implementation stage of a code-change tool. A human has approved the plan below.",
  "Implement it by calling submit_edits once with all edits. You may read files first; you cannot run commands.",
  "",
  "Rules for edits:",
  "- Only files listed in the approved plan may change; 'create' files must use a create edit.",
  "- A replace edit's `search` must be copied exactly from the current file and occur exactly once.",
  "  Include a few surrounding lines if needed to make it unique. Read the file before editing it.",
  "- Follow the existing code style. Keep the change minimal and complete, including the planned tests.",
  "- If submit_edits returns errors, fix them and call it again. Nothing is written until all edits are valid.",
  "",
  UNTRUSTED_DATA_RULES,
].join("\n");

/** Implementation stage: the model proposes edits as data; edits are validated against the approved plan and applied. */
export async function implementPlan(options: ImplementOptions): Promise<ImplementResult> {
  const approved = options.plan.changes.map((c) => ({ path: c.path, action: c.action }));
  const result = await runToolLoop({
    stage: "implement",
    llm: options.llm,
    system: IMPLEMENT_SYSTEM_PROMPT,
    initialPrompt: [
      "Ticket:",
      wrapUntrusted("ticket", redactSecrets(options.ticket).text),
      "Approved plan (approved by a human; the file list is the write scope):",
      JSON.stringify(options.plan, null, 2),
    ].join("\n\n"),
    fs: options.fs,
    submitTool: {
      name: "submit_edits",
      description: "Submit all file edits at once. They are validated against the approved plan and applied atomically.",
      input_schema: submitEditsInputSchema(),
    },
    onSubmit: async (input) => {
      const parsed = SubmitEditsSchema.safeParse(input);
      if (!parsed.success) {
        return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
      }
      const prepared = await prepareEdits(parsed.data.edits, { guard: options.guard, approved });
      if (!prepared.ok) return { ok: false, errors: prepared.errors };
      await applyWrites(prepared.writes);
      return {
        ok: true,
        value: {
          files: prepared.writes.map((w) => ({ path: w.relative, created: w.created })),
          untouchedApprovedFiles: prepared.untouched,
          notes: parsed.data.notes,
        },
      };
    },
    nudgeText: "You have not submitted the edits yet. Call submit_edits with all edits.",
    ...pick(options, ["audit", "effort", "maxTurns", "maxSubmitAttempts"]),
  });
  return { ...result.value, turns: result.turns, usage: result.usage };
}

function submitEditsInputSchema() {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(SubmitEditsSchema) as Record<string, unknown>;
  return schema as { type: "object"; [k: string]: unknown };
}
