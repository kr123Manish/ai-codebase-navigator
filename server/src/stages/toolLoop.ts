import { z } from "zod";
import {
  LLMRefusalError,
  LLMTruncatedError,
  type LLMClient,
  type LLMEffort,
  type LLMMessage,
  type LLMMessageParam,
  type LLMTool,
  type LLMToolResultBlockParam,
  type LLMToolUseBlock,
} from "../llm/llmClient.js";
import { redactSecrets } from "../security/redact.js";
import { wrapUntrusted } from "../security/untrusted.js";
import { BinaryFileError, NotAFileError, type FsTools } from "../tools/fsTools.js";
import { WorkspaceViolationError } from "../tools/workspaceGuard.js";

export type AuditFn = (kind: "llm_call" | "tool_call", data: unknown) => void | Promise<void>;

export type SubmitOutcome<T> = { ok: true; value: T } | { ok: false; errors: string[] };

export interface ToolLoopOptions<T> {
  stage: string;
  llm: LLMClient;
  system: string;
  initialPrompt: string;
  /** Read-only exploration tools are offered only when this is set. */
  fs?: FsTools;
  submitTool: LLMTool;
  /** Validates the submit tool's input. ok → the loop ends with this value; errors → sent back to the model. */
  onSubmit: (input: unknown) => Promise<SubmitOutcome<T>>;
  nudgeText: string;
  audit?: AuditFn;
  effort?: LLMEffort;
  maxTokens?: number;
  maxTurns?: number;
  maxSubmitAttempts?: number;
  maxNudges?: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export interface ToolLoopResult<T> {
  value: T;
  turns: number;
  usage: Usage;
}

export class ToolLoopError extends Error {
  override readonly name = "ToolLoopError";
  constructor(
    readonly reason: "max_turns" | "no_plan" | "invalid_plan" | "context_exceeded",
    message: string,
    readonly lastErrors: readonly string[] = [],
  ) {
    super(message);
  }
}

export const READ_TOOLS: readonly LLMTool[] = [
  {
    name: "list_files",
    description: "List files and directories (read-only). Secret files, .git and node_modules are hidden.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory relative to the repo root; default '.'" },
        maxDepth: { type: "integer", minimum: 1, maximum: 10, description: "Default 3" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "read_file",
    description: "Read a text file (read-only), optionally a 1-based inclusive line range. Large files are truncated.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        startLine: { type: "integer", minimum: 1 },
        endLine: { type: "integer", minimum: 1 },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "search_text",
    description: "Case-insensitive literal (not regex) search across text files. Returns path, line and text.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 2, maxLength: 200 },
        path: { type: "string", description: "Directory to search; default '.'" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
];

/**
 * Bounded manual tool loop shared by the LLM stages. The model may call read-only tools (if `fs` is given)
 * and must finish with the stage's submit tool, whose input is validated by `onSubmit`.
 */
export async function runToolLoop<T>(o: ToolLoopOptions<T>): Promise<ToolLoopResult<T>> {
  const maxTurns = o.maxTurns ?? 30;
  const maxSubmitAttempts = o.maxSubmitAttempts ?? 3;
  const maxNudges = o.maxNudges ?? 2;
  const audit = o.audit ?? (() => undefined);
  const submitName = o.submitTool.name;
  const tools: LLMTool[] = [...(o.fs ? READ_TOOLS : []), o.submitTool];

  const messages: LLMMessageParam[] = [{ role: "user", content: o.initialPrompt }];
  const usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  let submitAttempts = 0;
  let nudges = 0;
  let lastErrors: string[] = [];

  for (let turn = 1; turn <= maxTurns; turn++) {
    const started = performance.now();
    const response = await o.llm.createMessage({
      max_tokens: o.maxTokens ?? 32_000,
      // Stable system prompt with a cache breakpoint: repeated turns reuse the cached prefix.
      system: [{ type: "text", text: o.system, cache_control: { type: "ephemeral" } }],
      tools,
      messages,
      output_config: { effort: o.effort ?? "high" },
    });
    addUsage(usage, response);
    await audit("llm_call", {
      stage: o.stage,
      turn,
      model: response.model,
      stopReason: response.stop_reason,
      usage: response.usage,
      durationMs: Math.round(performance.now() - started),
    });

    if (response.stop_reason === "refusal") throw new LLMRefusalError(response.stop_details?.category ?? null);
    if (response.stop_reason === "max_tokens") throw new LLMTruncatedError();
    if (response.stop_reason === "model_context_window_exceeded") {
      throw new ToolLoopError("context_exceeded", `${o.stage}: exceeded the model's context window`);
    }

    // Pass the assistant turn back unchanged (thinking and fallback blocks included).
    messages.push({ role: "assistant", content: response.content });
    if (response.stop_reason === "pause_turn") continue;

    const toolUses = response.content.filter((b): b is LLMToolUseBlock => b.type === "tool_use");
    if (toolUses.length === 0) {
      if (++nudges > maxNudges) {
        throw new ToolLoopError("no_plan", `${o.stage}: model stopped ${nudges} times without calling ${submitName}`);
      }
      messages.push({ role: "user", content: o.nudgeText });
      continue;
    }

    const results: LLMToolResultBlockParam[] = [];
    for (const use of toolUses) {
      if (use.name !== submitName) {
        results.push(o.fs ? await runReadTool(use, o.fs, audit, o.stage) : unknownTool(use, submitName));
        continue;
      }
      submitAttempts++;
      const outcome = await o.onSubmit(use.input);
      await audit("tool_call", {
        stage: o.stage,
        name: submitName,
        ok: outcome.ok,
        attempt: submitAttempts,
        errors: outcome.ok ? [] : outcome.errors,
      });
      if (outcome.ok) return { value: outcome.value, turns: turn, usage };
      lastErrors = outcome.errors;
      results.push({
        type: "tool_result",
        tool_use_id: use.id,
        is_error: true,
        content: `Your ${submitName} call was rejected by validation. Fix these problems and call ${submitName} again:\n- ${outcome.errors.join("\n- ")}`,
      });
    }

    if (submitAttempts >= maxSubmitAttempts) {
      throw new ToolLoopError("invalid_plan", `${o.stage}: ${submitName} failed validation ${submitAttempts} times`, lastErrors);
    }
    messages.push({ role: "user", content: results });
  }

  throw new ToolLoopError("max_turns", `${o.stage}: no valid ${submitName} within ${maxTurns} model calls`, lastErrors);
}

const ListInput = z.strictObject({ path: z.string().optional(), maxDepth: z.number().int().min(1).max(10).optional() });
const ReadInput = z.strictObject({
  path: z.string(),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
});
const SearchInput = z.strictObject({ query: z.string(), path: z.string().optional() });

class UnknownToolError extends Error {
  override readonly name = "UnknownToolError";
}

function unknownTool(use: LLMToolUseBlock, submitName: string): LLMToolResultBlockParam {
  return { type: "tool_result", tool_use_id: use.id, is_error: true, content: `unknown tool "${use.name}"; only ${submitName} is available` };
}

export async function runReadTool(
  use: LLMToolUseBlock,
  fs: FsTools,
  audit: AuditFn,
  stage: string,
): Promise<LLMToolResultBlockParam> {
  let source = use.name;
  try {
    let result: unknown;
    switch (use.name) {
      case "list_files": {
        const input = ListInput.parse(use.input);
        source = `list_files:${input.path ?? "."}`;
        result = await fs.listFiles(input.path ?? ".", input.maxDepth === undefined ? {} : { maxDepth: input.maxDepth });
        break;
      }
      case "read_file": {
        const input = ReadInput.parse(use.input);
        source = `read_file:${input.path}`;
        result = await fs.readFile(input.path, {
          ...(input.startLine === undefined ? {} : { startLine: input.startLine }),
          ...(input.endLine === undefined ? {} : { endLine: input.endLine }),
        });
        break;
      }
      case "search_text": {
        const input = SearchInput.parse(use.input);
        source = `search_text:${input.query}`;
        result = await fs.searchText(input.query, input.path === undefined ? {} : { dir: input.path });
        break;
      }
      default:
        throw new UnknownToolError(`unknown tool "${use.name}"; available: list_files, read_file, search_text and the submit tool`);
    }
    const redacted = redactSecrets(JSON.stringify(result, null, 1));
    const content = wrapUntrusted(source, redacted.text);
    await audit("tool_call", { stage, name: use.name, input: use.input, ok: true, resultChars: content.length, redactions: redacted.counts });
    return { type: "tool_result", tool_use_id: use.id, content };
  } catch (err) {
    if (!isExpectedToolError(err)) throw err;
    const message = err instanceof z.ZodError ? `invalid input: ${err.issues.map((i) => i.message).join("; ")}` : err.message;
    await audit("tool_call", { stage, name: use.name, input: use.input, ok: false, error: message });
    return { type: "tool_result", tool_use_id: use.id, is_error: true, content: message };
  }
}

/** Errors caused by the model's request (bad path, bad input) go back to the model; anything else fails the run. */
function isExpectedToolError(err: unknown): err is Error {
  return (
    err instanceof WorkspaceViolationError ||
    err instanceof BinaryFileError ||
    err instanceof NotAFileError ||
    err instanceof RangeError ||
    err instanceof z.ZodError ||
    err instanceof UnknownToolError
  );
}

function addUsage(total: Usage, response: LLMMessage): void {
  total.inputTokens += response.usage.input_tokens;
  total.outputTokens += response.usage.output_tokens;
  total.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
}
