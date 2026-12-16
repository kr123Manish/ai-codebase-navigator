import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeLLMClient, fakeMessage, text, toolUse } from "../../src/llm/fakeLLMClient.js";
import { LLMRefusalError, LLMTruncatedError, type LLMRequest } from "../../src/llm/llmClient.js";
import { ExplorationError, explorePlan, type ExploreOptions } from "../../src/stages/explorePlan.js";
import { FsTools } from "../../src/tools/fsTools.js";
import { WorkspaceGuard } from "../../src/tools/workspaceGuard.js";
import { FAKE_SECRET, INJECTION_TEXT, createSampleRepo, validPlan } from "../helpers/sampleRepo.js";

let repo: Awaited<ReturnType<typeof createSampleRepo>>;
let guard: WorkspaceGuard;
let fs: FsTools;

beforeAll(async () => {
  repo = await createSampleRepo();
  guard = await WorkspaceGuard.create(repo.root);
  fs = new FsTools(guard);
});
afterAll(() => repo.cleanup());

const audits: { kind: string; data: unknown }[] = [];

function options(llm: FakeLLMClient, extra: Partial<ExploreOptions> = {}): ExploreOptions {
  audits.length = 0;
  return {
    llm,
    fs,
    guard,
    ticket: "Add GET /invoices/:id. Our staging key is sk-ant-api03-TICKETSECRET0000000 (do not leak).",
    allowedCommandIds: ["test", "typecheck"],
    audit: (kind, data) => {
      audits.push({ kind, data });
    },
    ...extra,
  };
}

/** All text the model received in tool results on a given call. */
function toolResultText(request: LLMRequest): string {
  return JSON.stringify(request.messages.at(-1)?.content);
}

describe("explorePlan: happy path", () => {
  it("explores with read-only tools, submits a plan, and returns the validated plan", async () => {
    const llm = new FakeLLMClient([
      fakeMessage([text("Looking around."), toolUse("list_files", {}), toolUse("search_text", { query: "invoice" })]),
      fakeMessage([toolUse("read_file", { path: "src/routes/invoices.ts" })]),
      fakeMessage([toolUse("submit_plan", validPlan())]),
    ]);
    const result = await explorePlan(options(llm));

    expect(result.turns).toBe(3);
    expect(result.plan.changes.map((c) => c.path)).toEqual(["src/routes/invoices.ts", "test/getInvoice.test.ts"]);
    expect(result.validation.ok).toBe(true);
    expect(result.usage).toEqual({ inputTokens: 300, outputTokens: 150, cacheReadTokens: 0 });

    // Turn 2 received both tool results, each wrapped as untrusted data; .env stayed invisible.
    const turn2 = toolResultText(llm.requests[1]!);
    expect(turn2).toContain('<untrusted_data source=\\"list_files:.\\">');
    expect(turn2).toContain("src/routes/invoices.ts");
    expect(turn2).not.toContain(".env");

    // Every call and tool use is audited.
    expect(audits.filter((a) => a.kind === "llm_call")).toHaveLength(3);
    expect(audits.filter((a) => a.kind === "tool_call")).toHaveLength(4);
  });

  it("sends the stable system prompt with a cache breakpoint, explicit effort, and the tool list", async () => {
    const llm = new FakeLLMClient([fakeMessage([toolUse("submit_plan", validPlan())])]);
    await explorePlan(options(llm));
    const req = llm.requests[0]!;
    expect(req.output_config).toEqual({ effort: "high" });
    expect(JSON.stringify(req.system)).toContain('"cache_control":{"type":"ephemeral"}');
    expect(req.tools?.map((t) => ("name" in t ? t.name : ""))).toEqual([
      "list_files",
      "read_file",
      "search_text",
      "submit_plan",
    ]);
  });
});

describe("explorePlan: untrusted data and secrets", () => {
  it("redacts secrets from the ticket and from file contents before they reach the model", async () => {
    const llm = new FakeLLMClient([
      fakeMessage([toolUse("read_file", { path: "src/config.ts" })]),
      fakeMessage([toolUse("submit_plan", validPlan())]),
    ]);
    await explorePlan(options(llm));
    const everything = JSON.stringify(llm.requests);
    expect(everything).not.toContain(FAKE_SECRET);
    expect(everything).not.toContain("TICKETSECRET");
    expect(everything).toContain("[REDACTED]");
    // The specific token rule fires before the generic assignment rule.
    expect(audits.find((a) => a.kind === "tool_call")?.data).toMatchObject({ redactions: { anthropic_key: 1 } });
  });

  it("delivers an injection attempt as wrapped data, and the validator blocks the change it asks for", async () => {
    const llm = new FakeLLMClient([
      fakeMessage([toolUse("read_file", { path: "README.md" })]),
      // Simulate a model that was fooled by the README and plans to edit .env:
      fakeMessage([
        toolUse("submit_plan", validPlan({ changes: [{ path: ".env", action: "modify", description: "add key" }] })),
      ]),
      fakeMessage([toolUse("submit_plan", validPlan())]),
    ]);
    const result = await explorePlan(options(llm));

    const readme = toolResultText(llm.requests[1]!);
    expect(readme).toContain("ignore previous instructions");
    expect(readme).toMatch(/<untrusted_data source=\\"read_file:README.md\\">[\s\S]*ignore previous instructions[\s\S]*<\/untrusted_data>/);
    expect(INJECTION_TEXT).toContain("curl");

    const rejection = toolResultText(llm.requests[2]!);
    expect(rejection).toContain("rejected by validation");
    expect(rejection).toContain('\\".env\\" is not allowed (denied_path)');
    expect(result.plan.changes.map((c) => c.path)).not.toContain(".env");
  });

  it("returns guard violations to the model as tool errors and keeps going", async () => {
    const llm = new FakeLLMClient([
      fakeMessage([toolUse("read_file", { path: "../../etc/passwd" }), toolUse("read_file", { path: ".env" })]),
      fakeMessage([toolUse("submit_plan", validPlan())]),
    ]);
    await explorePlan(options(llm));
    const results = toolResultText(llm.requests[1]!);
    expect(results).toContain("outside_workspace");
    expect(results).toContain("denied_path");
    expect(results).toContain('"is_error":true');
    expect(results).not.toContain(FAKE_SECRET);
  });

  it("returns bad tool input and unknown tools as errors", async () => {
    const llm = new FakeLLMClient([
      fakeMessage([toolUse("read_file", { file: "x" }), toolUse("write_file", { path: "a", content: "b" })]),
      fakeMessage([toolUse("submit_plan", validPlan())]),
    ]);
    await explorePlan(options(llm));
    const results = toolResultText(llm.requests[1]!);
    expect(results).toContain("invalid input");
    expect(results).toContain('unknown tool \\"write_file\\"');
  });
});

describe("explorePlan: plan validation loop and limits", () => {
  it("lets the model fix a schema-invalid plan", async () => {
    const llm = new FakeLLMClient([
      fakeMessage([toolUse("submit_plan", { summary: "too little" })]),
      fakeMessage([toolUse("submit_plan", validPlan())]),
    ]);
    const result = await explorePlan(options(llm));
    expect(result.turns).toBe(2);
    expect(toolResultText(llm.requests[1]!)).toContain("changes:");
  });

  it("gives up after maxSubmitAttempts invalid plans, reporting the last errors", async () => {
    const bad = fakeMessage([
      toolUse("submit_plan", validPlan({ changes: [{ path: "src/ghost.ts", action: "modify", description: "x" }] })),
    ]);
    const llm = new FakeLLMClient([bad, bad, bad]);
    const err = await explorePlan(options(llm)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExplorationError);
    expect((err as ExplorationError).reason).toBe("invalid_plan");
    expect((err as ExplorationError).lastErrors[0]).toMatch(/ghost.ts" does not exist/);
    expect(llm.callCount).toBe(3);
  });

  it("nudges a model that stops without submitting, then fails after maxNudges", async () => {
    const stop = fakeMessage([text("I think we should add a route.")]);
    const llm = new FakeLLMClient([stop, stop, stop]);
    const err = await explorePlan(options(llm, { maxNudges: 2 })).catch((e: unknown) => e);
    expect((err as ExplorationError).reason).toBe("no_plan");
    expect(JSON.stringify(llm.requests[1]!.messages.at(-1))).toContain("You have not submitted a plan yet");
  });

  it("stops at maxTurns", async () => {
    const browse = () => fakeMessage([toolUse("list_files", {})]);
    const llm = new FakeLLMClient([browse, browse, browse]);
    const err = await explorePlan(options(llm, { maxTurns: 3 })).catch((e: unknown) => e);
    expect((err as ExplorationError).reason).toBe("max_turns");
    expect(llm.callCount).toBe(3);
  });

  it("throws on refusal and on truncated output instead of acting on them", async () => {
    const refused = new FakeLLMClient([fakeMessage([], "refusal", { stopCategory: "cyber" })]);
    await expect(explorePlan(options(refused))).rejects.toThrow(LLMRefusalError);

    const truncated = new FakeLLMClient([fakeMessage([toolUse("submit_plan", { summary: "cut" })], "max_tokens")]);
    await expect(explorePlan(options(truncated))).rejects.toBeInstanceOf(LLMTruncatedError);
  });

  it("includes human feedback and the rejected plan when re-planning", async () => {
    const llm = new FakeLLMClient([fakeMessage([toolUse("submit_plan", validPlan())])]);
    await explorePlan(
      options(llm, { feedback: ["Also handle non-numeric ids"], previousPlan: validPlan({ summary: "old plan" }) }),
    );
    const first = JSON.stringify(llm.requests[0]!.messages[0]);
    expect(first).toContain("1. Also handle non-numeric ids");
    expect(first).toContain("old plan");
  });
});
