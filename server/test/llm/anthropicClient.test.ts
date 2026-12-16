import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { AnthropicLLMClient } from "../../src/llm/anthropicClient.js";
import { fakeMessage, text } from "../../src/llm/fakeLLMClient.js";

/** Minimal stand-in for the SDK client: records the params passed to beta.messages.stream(). */
function stubClient() {
  const calls: unknown[] = [];
  const client = {
    beta: {
      messages: {
        stream: (params: unknown) => {
          calls.push(params);
          return { finalMessage: async () => fakeMessage([text("hi")]) };
        },
      },
    },
  };
  // Cast: the stub implements only the one method this class calls.
  return { client: client as unknown as Pick<Anthropic, "beta">, calls };
}

describe("AnthropicLLMClient", () => {
  it("uses claude-opus-5-5 with server-side refusal fallback by default", async () => {
    const { client, calls } = stubClient();
    const llm = new AnthropicLLMClient({ client });
    const msg = await llm.createMessage({ max_tokens: 100, messages: [{ role: "user", content: "x" }] });

    expect(llm.model).toBe("claude-opus-5-5");
    expect(msg.content[0]).toMatchObject({ type: "text", text: "hi" });
    expect(calls[0]).toMatchObject({
      model: "claude-opus-5-5",
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      max_tokens: 100,
    });
  });

  it("can be configured with another model and without fallback", async () => {
    const { client, calls } = stubClient();
    await new AnthropicLLMClient({ client, model: "claude-sonnet-5-5", refusalFallback: false }).createMessage({
      max_tokens: 10,
      messages: [{ role: "user", content: "x" }],
    });
    expect(calls[0]).toMatchObject({ model: "claude-sonnet-5-5" });
    expect(calls[0]).not.toHaveProperty("fallbacks");
    expect(calls[0]).not.toHaveProperty("betas");
  });

  it("can be constructed without credentials (client is created on first call)", () => {
    expect(() => new AnthropicLLMClient()).not.toThrow();
  });
});
