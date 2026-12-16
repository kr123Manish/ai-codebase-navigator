import type { LLMClient, LLMMessage, LLMRequest } from "./llmClient.js";

export type FakeBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown };

export type FakeStep = LLMMessage | ((request: LLMRequest, callIndex: number) => LLMMessage);

/**
 * Scripted LLM for tests: returns the scripted responses in order and records every request it received.
 * It fails loudly when the script runs out, so a test can never silently loop forever.
 */
export class FakeLLMClient implements LLMClient {
  readonly model = "fake-model";
  readonly requests: LLMRequest[] = [];
  private next = 0;

  constructor(private readonly script: readonly FakeStep[]) {}

  async createMessage(request: LLMRequest): Promise<LLMMessage> {
    // Deep copy: callers keep appending to the same messages array after the call.
    this.requests.push(structuredClone(request));
    const step = this.script[this.next];
    if (step === undefined) throw new Error(`FakeLLMClient script exhausted after ${this.next} calls`);
    const index = this.next++;
    return typeof step === "function" ? step(request, index) : step;
  }

  get callCount(): number {
    return this.next;
  }
}

/** Builds a message with only the fields this app reads. */
export function fakeMessage(
  content: FakeBlock[],
  stopReason: LLMMessage["stop_reason"] = content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
  extra: { stopCategory?: string } = {},
): LLMMessage {
  const message = {
    id: `msg_fake_${Math.random().toString(36).slice(2)}`,
    type: "message",
    role: "assistant",
    model: "fake-model",
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    stop_details: stopReason === "refusal" ? { type: "refusal", category: extra.stopCategory ?? null } : null,
    usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  };
  // Cast: BetaMessage has many optional/nullable fields the app never reads; a test double fills only what's used.
  return message as unknown as LLMMessage;
}

export const toolUse = (name: string, input: unknown, id = `toolu_${name}_${Math.random().toString(36).slice(2, 8)}`) =>
  ({ type: "tool_use", id, name, input }) as const;

export const text = (value: string) => ({ type: "text", text: value }) as const;
