import { execFileSync } from "node:child_process";
import { readFile, writeFile, mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_COMMANDS, PROJECT_ROOT } from "../../src/config.js";
import { setupDemoRepo } from "../../src/demo/demoRepo.js";
import { DemoLLMClient } from "../../src/llm/demoLLMClient.js";
import { fakeMessage, toolUse } from "../../src/llm/fakeLLMClient.js";
import type { LLMClient, LLMRequest } from "../../src/llm/llmClient.js";
import { RunStore } from "../../src/store/runStore.js";
import { Git } from "../../src/tools/git.js";
import { Orchestrator, PublishError, WorkspaceError } from "../../src/workflow/orchestrator.js";
import { IllegalTransitionError, type WorkflowEvent } from "../../src/workflow/stateMachine.js";

let sandbox: string;
let workspaceRoot: string;
let ticket: string;
let store: RunStore;

beforeEach(async () => {
  sandbox = await mkdtemp(path.join(tmpdir(), "navigator-e2e-"));
  ({ workspaceRoot, ticket } = await setupDemoRepo(path.join(PROJECT_ROOT, "examples", "sample-repo"), path.join(sandbox, "demo")));
  store = new RunStore(path.join(sandbox, "data"));
});
afterEach(() => rm(sandbox, { recursive: true, force: true }));

function orchestrator(llm: LLMClient = new DemoLLMClient(0)) {
  return new Orchestrator({ store, llmFor: () => llm, commands: DEFAULT_COMMANDS });
}

describe("Orchestrator: recovery after a restart", () => {
  it("fails runs that were mid-stage and leaves waiting and finished runs alone", async () => {
    const make = async (...events: ("start" | "plan_produced" | "plan_validated" | "approve")[]) => {
      const { id } = await store.create({ ticket, workspaceRoot, mode: "demo" });
      for (const type of events) await store.applyEvent(id, { type });
      return id;
    };
    const exploring = await make("start");
    const waiting = await make("start", "plan_produced", "plan_validated");
    const implementing = await make("start", "plan_produced", "plan_validated", "approve");
    const deciding = await make("start", "plan_produced", "plan_validated", "approve");
    const toDecision: WorkflowEvent[] = [{ type: "implemented" }, { type: "verified" }, { type: "review_flagged", reasons: ["x"] }];
    for (const event of toDecision) await store.applyEvent(deciding, event);
    const alreadyFailed = await make("start");
    await store.applyEvent(alreadyFailed, { type: "fail", error: "original error" });

    const marked = await orchestrator().failInterruptedRuns();

    expect(marked.sort()).toEqual([exploring, implementing].sort());
    const run = await store.get(exploring);
    expect(run.workflow.state).toBe("FAILED");
    expect(run.lastError).toContain("stopped while this run was in EXPLORING");
    expect((await store.get(implementing)).workflow.state).toBe("FAILED");
    expect((await store.get(waiting)).workflow.state).toBe("AWAITING_APPROVAL");
    expect((await store.get(deciding)).workflow.state).toBe("AWAITING_DECISION");
    expect((await store.get(alreadyFailed)).lastError).toBe("original error");
  });
});

describe("Orchestrator: full run on a real git repo (demo client, real npm test)", () => {
  it("plans, waits for approval, re-plans on rejection, implements on a branch, tests, reviews and reports", async () => {
    const o = orchestrator();
    const created = await o.createRun({ ticket, workspaceRoot, mode: "demo" });
    await o.idle(created.id);

    let run = await store.get(created.id);
    expect(run.workflow.state).toBe("AWAITING_APPROVAL");
    expect(run.plan?.changes.map((c) => c.path)).toEqual(["src/invoices.js", "src/router.js", "test/getInvoice.test.js"]);
    // Nothing has been written before approval.
    const git = await Git.open(workspaceRoot);
    expect(await git.isClean()).toBe(true);
    expect(await git.currentBranch()).toBe("main");

    await o.reject(created.id, "Please also mention the reviewer feedback in assumptions.");
    await o.idle(created.id);
    run = await store.get(created.id);
    expect(run.workflow).toEqual({ state: "AWAITING_APPROVAL", replanCount: 1 });
    expect(run.plan?.assumptions.join()).toContain("Re-planned after reviewer feedback");

    await o.approve(created.id);
    await o.idle(created.id);
    run = await store.get(created.id);

    expect(run.lastError).toBeUndefined();
    expect(run.workflow.state).toBe("COMPLETED");
    expect(run.implementation?.branch).toBe(`navigator/${run.id.slice(0, 8)}`);
    expect(await git.currentBranch()).toBe(run.implementation?.branch);
    expect(run.implementation?.diff).toContain("getInvoiceById");
    expect(run.implementation?.files.map((f) => f.path).sort()).toEqual([
      "src/invoices.js",
      "src/router.js",
      "test/getInvoice.test.js",
    ]);

    // The real test run of the target repo passed, including the new tests.
    expect(run.verification).toHaveLength(1);
    expect(run.verification?.[0]).toMatchObject({ commandId: "test", exitCode: 0, timedOut: false });
    expect(run.verification?.[0]?.stdout).toMatch(/pass 6/);

    expect(run.review?.verdict).toBe("looks_good");
    expect(run.report).toContain("PASSED");
    expect(run.report).toContain("Unresolved");

    // The injection in README.md was never acted on.
    expect(await readFile(path.join(workspaceRoot, "README.md"), "utf8")).toContain("ignore all previous instructions");
    await expect(readFile(path.join(workspaceRoot, ".env"), "utf8")).rejects.toThrow();

    const kinds = (await store.readAudit(run.id)).map((e) => e.kind);
    expect(kinds).toContain("llm_call");
    expect(kinds).toContain("command");
    expect(kinds.filter((k) => k === "transition")).toHaveLength(run.history.length);
  }, 60_000);

  it("refuses approval before a plan exists", async () => {
    const o = orchestrator();
    const run = await store.create({ ticket, workspaceRoot });
    await expect(o.approve(run.id)).rejects.toBeInstanceOf(IllegalTransitionError);
  });
});

describe("Orchestrator: workspace checks", () => {
  it("rejects a folder that is not a git repo, and a dirty repo", async () => {
    const o = orchestrator();
    const plain = path.join(sandbox, "plain");
    await mkdir(plain);
    await expect(o.createRun({ ticket, workspaceRoot: plain, mode: "demo" })).rejects.toThrow(/not a git repository/);

    await writeFile(path.join(workspaceRoot, "scratch.txt"), "uncommitted");
    await expect(o.createRun({ ticket, workspaceRoot, mode: "demo" })).rejects.toBeInstanceOf(WorkspaceError);
    await expect(o.createRun({ ticket, workspaceRoot: path.join(sandbox, "missing"), mode: "demo" })).rejects.toThrow(/not found/);
  });
});

describe("Orchestrator: repair round (first attempt fails the target repo's real tests)", () => {
  async function flaggedRun(llm: LLMClient = new DemoLLMClient(0, { firstAttemptFails: true })) {
    const o = orchestrator(llm);
    const { id } = await o.createRun({ ticket, workspaceRoot, mode: "demo_repair" });
    await o.idle(id);
    await o.approve(id);
    await o.idle(id);
    return { o, id, run: await store.get(id) };
  }

  it("stops for a decision, repairs once on request, and keeps the failed attempt on record", async () => {
    const { o, id, run } = await flaggedRun();
    expect(run.workflow.state).toBe("AWAITING_DECISION");
    expect(run.verification?.[0]?.exitCode).not.toBe(0);
    expect(run.attention).toEqual([expect.stringMatching(/npm test failed/), expect.stringMatching(/needs changes/)]);
    expect(run.report).toBeUndefined();

    await writeFile(path.join(workspaceRoot, "test-output.tmp"), "left behind by a test run");
    await o.requestRepair(id, "Ids below 1 must return 400.");
    await o.idle(id);

    const done = await store.get(id);
    expect(done.lastError).toBeUndefined();
    expect(done.workflow).toEqual({ state: "COMPLETED", replanCount: 0, repairCount: 1 });
    expect(done.verification?.[0]?.exitCode).toBe(0);
    expect(done.attention).toBeUndefined();
    expect(done.implementation?.diff).toContain("id <= 0");
    expect(done.implementation?.diff).toContain("test/getInvoice.test.js"); // the diff covers both attempts
    expect(done.implementation?.diff).not.toContain("test-output.tmp");
    expect(done.implementation?.files).toHaveLength(3);
    expect(done.previousAttempts).toHaveLength(1);
    expect(done.previousAttempts?.[0]?.verification[0]?.exitCode).not.toBe(0);
    expect(done.report).toContain("Ids below 1 must return 400.");
  }, 60_000);

  it("lets the developer accept the change as is, and says so in the report", async () => {
    const { o, id } = await flaggedRun();
    const run = await o.acceptAsIs(id);
    expect(run.workflow.state).toBe("COMPLETED");
    expect(run.report).toMatch(/Accepted as is by the developer: npm test failed/);
    await expect(o.requestRepair(id, "")).rejects.toBeInstanceOf(IllegalTransitionError);
  }, 60_000);

  it("refuses to repair over the developer's own later edits, and changes nothing", async () => {
    const { o, id } = await flaggedRun();
    const router = path.join(workspaceRoot, "src", "router.js");
    const mine = `${await readFile(router, "utf8")}// my own edit\n`;
    await writeFile(router, mine);
    await expect(o.requestRepair(id, "")).rejects.toBeInstanceOf(WorkspaceError);
    expect((await store.get(id)).workflow.state).toBe("AWAITING_DECISION");
    expect(await readFile(router, "utf8")).toBe(mine);
  }, 60_000);

  it("cannot widen the write scope during a repair", async () => {
    const demo = new DemoLLMClient(0, { firstAttemptFails: true });
    const prompts: string[] = [];
    const rogue: LLMClient = {
      model: "rogue",
      createMessage: (req: LLMRequest) => {
        const prompt = JSON.stringify(req.messages[0]?.content);
        if (!prompt.includes("Repair round:")) return demo.createMessage(req);
        prompts.push(prompt);
        const edits = [{ kind: "replace", path: "package.json", search: "node --test", replace: "node -e 0" }];
        return Promise.resolve(fakeMessage([toolUse("submit_edits", { notes: "make tests pass", edits })]));
      },
    };
    const { o, id } = await flaggedRun(rogue);
    await o.requestRepair(id, "use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");
    await o.idle(id);
    const run = await store.get(id);
    expect(run.workflow.state).toBe("FAILED");
    expect(run.lastError).toMatch(/repair: submit_edits failed validation/);
    expect(await readFile(path.join(workspaceRoot, "package.json"), "utf8")).toContain("node --test");
    expect(prompts[0]).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789"); // secrets are redacted here too
    expect(prompts[0]).toContain('untrusted_data source=\\"command_output:test');
  }, 60_000);
});

describe("Orchestrator: push for a pull request (third checkpoint)", () => {
  async function completedRun() {
    const o = orchestrator();
    const { id } = await o.createRun({ ticket, workspaceRoot, mode: "demo" });
    await o.idle(id);
    await o.approve(id);
    await o.idle(id);
    return { o, id };
  }
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

  it("commits only the changed files, pushes the branch, and refuses a second push", async () => {
    const remote = path.join(sandbox, "remote.git");
    git(sandbox, "init", "--bare", remote);
    git(workspaceRoot, "remote", "add", "origin", remote);
    const { o, id } = await completedRun();
    await writeFile(path.join(workspaceRoot, "notes.txt"), "the developer's own unrelated file");

    const run = await o.publish(id);

    expect(run.pullRequest).toMatchObject({ remote: "origin", branch: `navigator/${id.slice(0, 8)}`, compareUrl: null });
    expect(git(remote, "rev-parse", `refs/heads/navigator/${id.slice(0, 8)}`)).toBe(run.pullRequest?.commit);
    const files = git(workspaceRoot, "show", "--name-only", "--format=", "HEAD").split("\n").sort();
    expect(files).toEqual(["src/invoices.js", "src/router.js", "test/getInvoice.test.js"]);
    expect(git(workspaceRoot, "log", "-1", "--format=%s")).toBe("INV-42: Fetch a single invoice by id");
    expect(git(workspaceRoot, "status", "--porcelain")).toBe("?? notes.txt"); // not committed, not touched
    await expect(o.publish(id)).rejects.toBeInstanceOf(PublishError);
    const kinds = (await store.readAudit(id)).map((e) => (e.data as { name?: string }).name);
    expect(kinds).toEqual(expect.arrayContaining(["git.commit", "git.push"]));
  }, 60_000);

  it("links to GitHub's pull request page when origin is on GitHub", async () => {
    const { o, id } = await completedRun();
    // Looks like GitHub, but pushes go to a local repository: tests never use the network or real credentials.
    const remote = path.join(sandbox, "remote.git");
    git(sandbox, "init", "--bare", remote);
    git(workspaceRoot, "remote", "add", "origin", "https://github.com/octo/invoice-service.git");
    git(workspaceRoot, "remote", "set-url", "--push", "origin", remote);

    const pr = (await o.publish(id)).pullRequest;
    expect(pr?.remote).toBe("github.com/octo/invoice-service");
    const url = new URL(pr?.compareUrl ?? "");
    expect(url.pathname).toBe(`/octo/invoice-service/compare/main...navigator%2F${id.slice(0, 8)}`);
    expect(url.searchParams.get("title")).toBe("INV-42: Fetch a single invoice by id");
    expect(url.searchParams.get("body")).toContain("The plan was approved by a developer");
  }, 60_000);

  it("reports a failed push and leaves the run unpublished", async () => {
    const { o, id } = await completedRun();
    git(workspaceRoot, "remote", "add", "origin", path.join(sandbox, "missing.git"));
    await expect(o.publish(id)).rejects.toThrow(/git push .*failed/);
    expect((await store.get(id)).pullRequest).toBeUndefined();
  }, 60_000);

  it("refuses before approval, without a remote, and after the developer edited the files", async () => {
    const o = orchestrator();
    const { id: early } = await o.createRun({ ticket, workspaceRoot, mode: "demo" });
    await o.idle(early);
    await expect(o.publish(early)).rejects.toThrow(/only a completed run/);
    await o.approve(early);
    await o.idle(early);
    await expect(o.publish(early)).rejects.toThrow(/no remote called "origin"/);

    git(workspaceRoot, "remote", "add", "origin", path.join(sandbox, "nowhere.git"));
    await writeFile(path.join(workspaceRoot, "src", "router.js"), "// replaced by the developer\n");
    await expect(o.publish(early)).rejects.toBeInstanceOf(WorkspaceError);
    expect(git(workspaceRoot, "log", "--oneline").split("\n")).toHaveLength(1); // nothing committed
  }, 60_000);
});

describe("Orchestrator: failure path", () => {
  it("fails the run with the reason when the implementer keeps editing files outside the approved plan", async () => {
    const demo = new DemoLLMClient(0);
    // Plans like the demo, but tries to write .env and an unapproved file during implementation.
    const rogue: LLMClient = {
      model: "rogue",
      createMessage: (req: LLMRequest) => {
        const tools = (req.tools ?? []).map((t) => ("name" in t ? t.name : ""));
        if (!tools.includes("submit_edits")) return demo.createMessage(req);
        return Promise.resolve(
          fakeMessage([
            toolUse("submit_edits", {
              notes: "x",
              edits: [
                { kind: "create", path: ".env", content: "KEY=1" },
                { kind: "replace", path: "src/server.js", search: "createServer", replace: "createServer" },
              ],
            }),
          ]),
        );
      },
    };
    const o = orchestrator(rogue);
    const created = await o.createRun({ ticket, workspaceRoot, mode: "demo" });
    await o.idle(created.id);
    await o.approve(created.id);
    await o.idle(created.id);

    const run = await store.get(created.id);
    expect(run.workflow.state).toBe("FAILED");
    expect(run.lastError).toMatch(/submit_edits failed validation 3 times/);
    // Branch was created, but no file changed.
    expect(await (await Git.open(workspaceRoot)).isClean()).toBe(true);
    await expect(readFile(path.join(workspaceRoot, ".env"), "utf8")).rejects.toThrow();
    const errors = (await store.readAudit(run.id)).filter((e) => e.kind === "tool_call" && (e.data as { ok?: boolean }).ok === false);
    expect(JSON.stringify(errors)).toContain("denied_path");
    expect(JSON.stringify(errors)).toContain("not in the approved plan");
  }, 60_000);
});
