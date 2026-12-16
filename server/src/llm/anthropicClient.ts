import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_MODEL, type LLMClient, type LLMMessage, type LLMRequest } from "./llmClient.js";

export interface AnthropicLLMClientOptions {
  model?: string;
  /**
   * Server-side refusal fallback: if a safety classifier declines the request (e.g. a false positive on
   * security-related code), the API re-runs it on a fallback model inside the same call. On by default.
   */
  refusalFallback?: boolean;
  /** Injectable for tests; by default a client is created on first use from the environment. */
  client?: Pick<Anthropic, "beta">;
}

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/**
 * Real Claude API client. Credentials come from the environment (ANTHROPIC_API_KEY or an `ant auth login`
 * profile) via the SDK's default constructor; this class never sees or logs a key.
 */
export class AnthropicLLMClient implements LLMClient {
  readonly model: string;
  private readonly refusalFallback: boolean;
  private client: Pick<Anthropic, "beta"> | undefined;

  constructor(options: AnthropicLLMClientOptions = {}) {
    this.model = options.model ?? DEFAULT_MODEL;
    this.refusalFallback = options.refusalFallback ?? true;
    this.client = options.client;
  }

  async createMessage(request: LLMRequest): Promise<LLMMessage> {
    // Created lazily so the server can start (and tests can run) without credentials.
    this.client ??= new Anthropic();
    // Streaming avoids HTTP timeouts on long, high-max_tokens turns; finalMessage() gives the complete message.
    const stream = this.client.beta.messages.stream({
      ...request,
      model: this.model,
      ...(this.refusalFallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
    });
    return stream.finalMessage();
  }
}
