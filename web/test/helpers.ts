import { vi } from "vitest";
import type { Run, State } from "../src/api.js";

export function makeRun(state: State, extra: Partial<Run> = {}): Run {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    createdAt: "2026-12-17T10:00:00.000Z",
    ticket: "INV-42: Fetch a single invoice by id",
    workspaceRoot: "/repos/invoice-service",
    mode: "demo",
    workflow: { state, replanCount: 0 },
    history: [],
    feedback: [],
    allowedEvents: [],
    plan: {
      summary: "Add the route",
      goals: [],
      acceptanceCriteria: [],
      relevantFiles: [],
      existingPatterns: [],
      changes: [{ path: "src/router.js", action: "modify", description: "Add the route" }],
      assumptions: [],
      openQuestions: [],
      risks: [],
      testStrategy: { commandIds: ["test"], newOrUpdatedTests: [] },
    },
    ...extra,
  };
}

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

type Reply = { status?: number; body: unknown } | Error;

/** Replaces fetch. `handler` returns the reply for each request; an Error simulates a lost connection. */
export function mockApi(handler: (call: Call) => Reply, usage: unknown = { stages: [], total: {} }): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      path: url,
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    };
    // Answered separately, so it never disturbs handlers that count polling requests.
    if (call.path.endsWith("/usage")) return new Response(JSON.stringify(usage));
    calls.push(call);
    const reply = handler(call);
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
  return calls;
}
