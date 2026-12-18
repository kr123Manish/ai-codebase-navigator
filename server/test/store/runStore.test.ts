import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CorruptRunError, InvalidRunIdError, RunNotFoundError, RunStore } from "../../src/store/runStore.js";
import { IllegalTransitionError } from "../../src/workflow/stateMachine.js";

let baseDir: string;
let store: RunStore;
let tick: number;

beforeEach(async () => {
  baseDir = await mkdtemp(path.join(tmpdir(), "navigator-store-"));
  tick = 0;
  // Deterministic clock: each call is one second later.
  store = new RunStore(baseDir, { now: () => new Date(Date.UTC(2026, 11, 16, 12, 0, tick++)) });
});

afterEach(async () => {
  await rm(baseDir, { recursive: true, force: true });
});

const input = { ticket: "Add GET /invoices/:id", workspaceRoot: "C:/repos/demo" };

describe("RunStore: create and read", () => {
  it("creates a run in CREATED state and reads it back", async () => {
    const run = await store.create(input);
    expect(run.workflow).toEqual({ state: "CREATED", replanCount: 0 });
    expect(await store.get(run.id)).toEqual(run);
    const raw = JSON.parse(await readFile(path.join(baseDir, "runs", run.id, "run.json"), "utf8"));
    expect(raw.ticket).toBe(input.ticket);
  });

  it("lists runs newest first", async () => {
    const a = await store.create(input);
    const b = await store.create(input);
    expect((await store.list()).map((r) => r.id)).toEqual([b.id, a.id]);
  });

  it("returns an empty list before any run exists", async () => {
    expect(await store.list()).toEqual([]);
  });

  it("reports unknown runs as not found", async () => {
    await expect(store.get("00000000-0000-4000-8000-000000000000")).rejects.toBeInstanceOf(RunNotFoundError);
  });
});

describe("RunStore: run id is untrusted (it comes from the URL)", () => {
  it.each(["../../etc/passwd", "..", "abc", "00000000-0000-4000-8000-000000000000/../x", ""])(
    "rejects %j before touching the disk",
    async (id) => {
      await expect(store.get(id)).rejects.toBeInstanceOf(InvalidRunIdError);
      await expect(store.applyEvent(id, { type: "start" })).rejects.toBeInstanceOf(InvalidRunIdError);
    },
  );
});

describe("RunStore: transitions and audit log", () => {
  it("applies events, records history, and audits every transition", async () => {
    const { id } = await store.create(input);
    await store.applyEvent(id, { type: "start" });
    await store.applyEvent(id, { type: "plan_produced" });
    await store.applyEvent(id, { type: "plan_validated" });
    const run = await store.applyEvent(id, { type: "reject", feedback: "also add a test" });

    expect(run.workflow).toEqual({ state: "EXPLORING", replanCount: 1 });
    expect(run.feedback).toEqual(["also add a test"]);
    expect(run.history.map((h) => `${h.from}->${h.to}`)).toEqual([
      "CREATED->EXPLORING",
      "EXPLORING->PLAN_READY",
      "PLAN_READY->AWAITING_APPROVAL",
      "AWAITING_APPROVAL->EXPLORING",
    ]);

    const audit = await store.readAudit(id);
    expect(audit.map((e) => e.kind)).toEqual(["run_created", "transition", "transition", "transition", "transition"]);
    expect(audit.every((e) => e.runId === id)).toBe(true);
  });

  it("refuses an illegal event, leaves the run unchanged, and audits the attempt", async () => {
    const { id } = await store.create(input);
    await store.applyEvent(id, { type: "start" });
    await expect(store.applyEvent(id, { type: "approve" })).rejects.toBeInstanceOf(IllegalTransitionError);

    expect((await store.get(id)).workflow.state).toBe("EXPLORING");
    const last = (await store.readAudit(id)).at(-1);
    expect(last?.kind).toBe("transition_rejected");
    expect(last?.data).toMatchObject({ from: "EXPLORING", event: "approve" });
  });

  it("stores the error message on fail", async () => {
    const { id } = await store.create(input);
    const run = await store.applyEvent(id, { type: "fail", error: "LLM timeout" });
    expect(run.workflow.state).toBe("FAILED");
    expect(run.lastError).toBe("LLM timeout");
  });

  it("uses the configured re-plan limit", async () => {
    const strict = new RunStore(baseDir, { maxReplans: 0 });
    const { id } = await strict.create(input);
    await strict.applyEvent(id, { type: "start" });
    await strict.applyEvent(id, { type: "plan_produced" });
    await expect(strict.applyEvent(id, { type: "plan_invalid", reason: "x" })).rejects.toThrow(/re-plan limit of 0/);
  });

  it("serialises concurrent events on one run: exactly one approve wins", async () => {
    const { id } = await store.create(input);
    for (const type of ["start", "plan_produced", "plan_validated"] as const) await store.applyEvent(id, { type });

    const results = await Promise.allSettled([
      store.applyEvent(id, { type: "approve" }),
      store.applyEvent(id, { type: "approve" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect((await store.get(id)).history.filter((h) => h.event === "approve")).toHaveLength(1);
  });

  it("leaves no temp files behind after writes", async () => {
    const { id } = await store.create(input);
    await store.applyEvent(id, { type: "start" });
    expect((await readdir(path.join(baseDir, "runs", id))).sort()).toEqual(["audit.jsonl", "run.json"]);
  });
});

/** Windows refuses to rename over a file that is open elsewhere. On other systems these pass trivially. */
describe("RunStore: saving while run.json is being read", () => {
  it("never fails a save while the same run is polled in a tight loop", async () => {
    const { id } = await store.create(input);
    let stop = false;
    const poll = async () => {
      while (!stop) await store.get(id);
    };
    const pollers = [poll(), poll()];
    try {
      for (let i = 0; i < 50; i++) await store.patch(id, { progress: `step ${i}` });
    } finally {
      stop = true;
      await Promise.all(pollers);
    }
    expect((await store.get(id)).progress).toBe("step 49");
  });

  it("waits for another program to release run.json", async () => {
    const { id } = await store.create(input);
    const handle = await open(path.join(baseDir, "runs", id, "run.json"), "r");
    const timer = setTimeout(() => void handle.close(), 150);
    try {
      await store.applyEvent(id, { type: "start" });
    } finally {
      clearTimeout(timer);
      await handle.close().catch(() => undefined);
    }
    expect((await store.get(id)).workflow.state).toBe("EXPLORING");
    expect((await readdir(path.join(baseDir, "runs", id))).sort()).toEqual(["audit.jsonl", "run.json"]);
  });
});

describe("RunStore: tampered files", () => {
  it("rejects a run.json that does not match the schema", async () => {
    const { id } = await store.create(input);
    const file = path.join(baseDir, "runs", id, "run.json");
    const raw = JSON.parse(await readFile(file, "utf8"));
    raw.workflow.state = "IMPLEMENTING_WITHOUT_APPROVAL";
    await writeFile(file, JSON.stringify(raw));
    await expect(store.get(id)).rejects.toBeInstanceOf(CorruptRunError);
  });

  it("rejects invalid JSON and skips corrupt runs when listing", async () => {
    const good = await store.create(input);
    const badId = "11111111-1111-4111-8111-111111111111";
    await mkdir(path.join(baseDir, "runs", badId), { recursive: true });
    await writeFile(path.join(baseDir, "runs", badId, "run.json"), "{not json");
    await expect(store.get(badId)).rejects.toBeInstanceOf(CorruptRunError);
    expect((await store.list()).map((r) => r.id)).toEqual([good.id]);
  });
});
