import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { DEFAULT_COMMANDS, PROJECT_ROOT } from "../src/config.js";
import { DemoLLMClient } from "../src/llm/demoLLMClient.js";
import { RunStore } from "../src/store/runStore.js";
import { Orchestrator } from "../src/workflow/orchestrator.js";

let server: Server;
let base: string;
let sandbox: string;
let orchestrator: Orchestrator;

beforeAll(async () => {
  sandbox = await mkdtemp(path.join(tmpdir(), "navigator-api-"));
  const store = new RunStore(path.join(sandbox, "data"));
  orchestrator = new Orchestrator({ store, llmFor: (mode) => new DemoLLMClient(0, { firstAttemptFails: mode === "demo_repair" }), commands: DEFAULT_COMMANDS });
  const app = createApp({
    api: {
      store,
      orchestrator,
      model: "claude-opus-5-5",
      sampleRepoDir: path.join(PROJECT_ROOT, "examples", "sample-repo"),
      demoDir: path.join(sandbox, "demo"),
    },
    allowedOrigins: ["http://localhost:5173"],
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(sandbox, { recursive: true, force: true });
});

const post = (url: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${url}`, {
    method: "POST",
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe("API", () => {
  it("serves config", async () => {
    const res = await fetch(`${base}/config`);
    expect(await res.json()).toEqual({ model: "claude-opus-5-5", modes: ["demo", "demo_repair", "claude"], commandIds: ["test", "typecheck", "lint"] });
  });

  it("runs the demo flow over HTTP", async () => {
    const setup = (await (await post("/demo/setup")).json()) as { workspaceRoot: string; ticket: string };
    expect(setup.ticket).toContain("INV-42");

    const created = await post("/runs", { ticket: setup.ticket, workspaceRoot: setup.workspaceRoot, mode: "demo" });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    await orchestrator.idle(id);

    const awaiting = (await (await fetch(`${base}/runs/${id}`)).json()) as { workflow: { state: string }; allowedEvents: string[] };
    expect(awaiting.workflow.state).toBe("AWAITING_APPROVAL");
    expect(awaiting.allowedEvents).toEqual(["approve", "reject", "fail"]);

    expect((await post(`/runs/${id}/reject`, { feedback: "" })).status).toBe(400);
    expect((await post(`/runs/${id}/approve`)).status).toBe(200);
    expect((await post(`/runs/${id}/approve`)).status).toBe(409); // double approval
    await orchestrator.idle(id);

    const done = (await (await fetch(`${base}/runs/${id}`)).json()) as { workflow: { state: string }; report: string };
    expect(done.workflow.state).toBe("COMPLETED");
    expect(done.report).toContain("Independent review");

    const list = (await (await fetch(`${base}/runs`)).json()) as { id: string; title: string }[];
    expect(list[0]).toMatchObject({ id, title: "INV-42: Fetch a single invoice by id" });
    const audit = (await (await fetch(`${base}/runs/${id}/audit`)).json()) as unknown[];
    expect(audit.length).toBeGreaterThan(10);
  }, 60_000);

  it("repairs a failed attempt over HTTP and reports usage", async () => {
    const setup = (await (await post("/demo/setup")).json()) as { workspaceRoot: string; ticket: string };
    const { id } = (await (await post("/runs", { ...setup, mode: "demo_repair" })).json()) as { id: string };
    await orchestrator.idle(id);
    // Neither decision is possible before the change exists.
    expect((await post(`/runs/${id}/accept`)).status).toBe(409);
    expect((await post(`/runs/${id}/repair`)).status).toBe(409);
    await post(`/runs/${id}/approve`);
    await orchestrator.idle(id);

    const flagged = (await (await fetch(`${base}/runs/${id}`)).json()) as { workflow: { state: string }; allowedEvents: string[] };
    expect(flagged.workflow.state).toBe("AWAITING_DECISION");
    expect(flagged.allowedEvents).toEqual(["accept_as_is", "request_repair", "fail"]);

    expect((await post(`/runs/${id}/repair`, { feedback: "x", files: [".env"] })).status).toBe(400);
    expect((await post(`/runs/${id}/repair`, { feedback: "reject 0 too" })).status).toBe(200);
    await orchestrator.idle(id);
    expect(((await (await fetch(`${base}/runs/${id}`)).json()) as typeof flagged).workflow.state).toBe("COMPLETED");

    const usage = (await (await fetch(`${base}/runs/${id}/usage`)).json()) as { stages: { stage: string; calls: number }[] };
    expect(usage.stages.map((s) => s.stage)).toEqual(["explore", "implement", "tests", "review", "repair"]);
    expect(usage.stages.find((s) => s.stage === "tests")?.calls).toBe(2);
  }, 60_000);

  it("validates input and maps errors to status codes", async () => {
    expect((await post("/runs", { ticket: "short", workspaceRoot: "x", mode: "demo" })).status).toBe(400);
    expect((await post("/runs", { ticket: "a long enough ticket", workspaceRoot: "C:/nope/missing", mode: "demo" })).status).toBe(400);
    expect((await post("/runs", { ticket: "a long enough ticket", workspaceRoot: ".", mode: "gpt" })).status).toBe(400);
    expect((await fetch(`${base}/runs/..%2F..%2Fetc`)).status).toBe(400);
    expect((await fetch(`${base}/runs/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
  });

  it("blocks cross-site requests (CSRF) and non-JSON posts", async () => {
    const evil = await post("/demo/setup", {}, { origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    const form = await fetch(`${base}/runs`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: '{"ticket":"x","workspaceRoot":"y","mode":"demo"}',
    });
    expect(form.status).toBe(415);
    expect((await fetch(`${base}/config`, { headers: { origin: "http://localhost:5173" } })).status).toBe(200);
  });
});
