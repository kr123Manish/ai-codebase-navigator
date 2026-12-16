import type Anthropic from "@anthropic-ai/sdk";

/*
 * The product talks to Claude through this interface only, so every stage can run against FakeLLMClient
 * in tests. Types are the SDK's beta Messages types (beta because we use server-side refusal fallbacks);
 * they are aliased here, not redefined.
 */
export type LLMMessage = Anthropic.Beta.Messages.BetaMessage;
export type LLMMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type LLMTool = Anthropic.Beta.Messages.BetaTool;
export type LLMToolUseBlock = Anthropic.Beta.Messages.BetaToolUseBlock;
export type LLMToolResultBlockParam = Anthropic.Beta.Messages.BetaToolResultBlockParam;
export type LLMEffort = NonNullable<NonNullable<Anthropic.Beta.Messages.BetaOutputConfig["effort"]>>;

/** What a stage may set. Model, betas and fallbacks are owned by the client implementation, not by stages. */
export type LLMRequest = Omit<
  Anthropic.Beta.Messages.MessageCreateParamsNonStreaming,
  "model" | "betas" | "fallbacks" | "stream"
>;

export interface LLMClient {
  readonly model: string;
  createMessage(request: LLMRequest): Promise<LLMMessage>;
}

export const DEFAULT_MODEL = "claude-opus-5-5";

/** Claude declined the request (stop_reason "refusal"), and any configured fallback declined too. */
export class LLMRefusalError extends Error {
  override readonly name = "LLMRefusalError";
  constructor(readonly category: string | null) {
    super(`the model declined the request${category ? ` (category: ${category})` : ""}`);
  }
}

/** Output hit max_tokens; a tool input may be cut off, so the turn must not be executed. */
export class LLMTruncatedError extends Error {
  override readonly name = "LLMTruncatedError";
  constructor() {
    super("model output was truncated at max_tokens; refusing to act on a partial response");
  }
}
