import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RunView } from "../src/RunView.js";
import { makeRun, mockApi } from "./helpers.js";

const noop = () => undefined;
const ID = makeRun("CREATED").id;
/** Polling happens once per second, so waits must be longer than that. */
const slow = { timeout: 4000 };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RunView: polling", () => {
  it("keeps updating after the developer approves the plan", async () => {
    let state: "AWAITING_APPROVAL" | "IMPLEMENTING" | "COMPLETED" = "AWAITING_APPROVAL";
    const calls = mockApi(({ method, path }) => {
      if (method === "POST" && path.endsWith("/approve")) {
        state = "IMPLEMENTING";
        return { body: makeRun("IMPLEMENTING") };
      }
      if (state === "IMPLEMENTING") state = "COMPLETED"; // the server finishes the work in the background
      return { body: makeRun(state) };
    });
    render(<RunView id={ID} onChange={noop} />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve plan" }));
    expect(await screen.findByText("completed", {}, slow)).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("recovers by itself after a failed request", async () => {
    let n = 0;
    mockApi(() => {
      n++;
      if (n === 2) return new Error("Failed to fetch");
      return { body: makeRun(n === 1 ? "EXPLORING" : "COMPLETED") };
    });
    render(<RunView id={ID} onChange={noop} />);
    expect(await screen.findByText("exploring")).toBeTruthy();
    expect(await screen.findByText("completed", {}, { timeout: 6000 })).toBeTruthy();
  }, 10_000);

  it("tells the developer while the connection is lost, and keeps showing the run", async () => {
    let n = 0;
    mockApi(() => (n++ === 0 ? { body: makeRun("EXPLORING") } : new Error("Failed to fetch")));
    render(<RunView id={ID} onChange={noop} />);
    expect(await screen.findByText(/Lost the connection/, {}, slow)).toBeTruthy();
    expect(screen.getByText("exploring")).toBeTruthy();
  });

  it("does not keep asking for a run that does not exist", async () => {
    const calls = mockApi(() => ({ status: 404, body: { error: "run not found" } }));
    render(<RunView id={ID} onChange={noop} />);
    expect(await screen.findByText("run not found")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 1200));
    expect(calls).toHaveLength(1);
  });
});

describe("RunView: plan approval", () => {
  it("needs feedback before a plan can be rejected, and sends it", async () => {
    const calls = mockApi(({ method }) => ({ body: makeRun(method === "POST" ? "EXPLORING" : "AWAITING_APPROVAL") }));
    render(<RunView id={ID} onChange={noop} />);
    const reject = (await screen.findByRole("button", { name: "Reject and re-plan" })) as HTMLButtonElement;
    expect(reject.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Or reject with feedback/), { target: { value: "Cover id 0" } });
    fireEvent.click(reject);
    await vi.waitFor(() => expect(calls.find((c) => c.method === "POST")).toBeTruthy());
    expect(calls.find((c) => c.method === "POST")).toMatchObject({ path: `/api/runs/${ID}/reject`, body: { feedback: "Cover id 0" } });
  });

  it("shows the server's reason when approval is refused", async () => {
    mockApi(({ method }) =>
      method === "POST" ? { status: 409, body: { error: "illegal transition" } } : { body: makeRun("AWAITING_APPROVAL") },
    );
    render(<RunView id={ID} onChange={noop} />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve plan" }));
    expect(await screen.findByText("illegal transition")).toBeTruthy();
  });
});

describe("RunView: decision after a flagged review", () => {
  const flagged = (allowedEvents: string[]) =>
    makeRun("AWAITING_DECISION", { attention: ["npm test failed (exit 1)."], allowedEvents });

  it("shows the problem and sends the repair instruction", async () => {
    const calls = mockApi(({ method }) => ({
      body: method === "POST" ? makeRun("IMPLEMENTING") : flagged(["accept_as_is", "request_repair"]),
    }));
    render(<RunView id={ID} onChange={noop} />);
    expect(await screen.findByText("npm test failed (exit 1).")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Instruction for the repair/), { target: { value: "0 must be rejected" } });
    fireEvent.click(screen.getByRole("button", { name: "Request repair" }));
    await vi.waitFor(() => expect(calls.find((c) => c.method === "POST")).toBeTruthy());
    expect(calls.find((c) => c.method === "POST")).toMatchObject({ path: `/api/runs/${ID}/repair`, body: { feedback: "0 must be rejected" } });
  });

  it("offers only 'accept as is' once the repair is used", async () => {
    mockApi(() => ({ body: flagged(["accept_as_is"]) }));
    render(<RunView id={ID} onChange={noop} />);
    expect(await screen.findByRole("button", { name: "Accept as is" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Request repair" })).toBeNull();
  });
});

describe("RunView: pull request", () => {
  const done = (extra = {}) =>
    makeRun("COMPLETED", {
      implementation: { branch: "navigator/1111", baseBranch: "main", files: [{ path: "src/router.js", created: false }], notes: "", diff: "", diffStat: "" },
      ...extra,
    });

  it("pushes only when the developer clicks, then links to GitHub's page", async () => {
    const pullRequest = { remote: "github.com/o/r", branch: "navigator/1111", commit: "abcdef123", compareUrl: "https://github.com/o/r/compare/main...navigator%2F1111?expand=1", pushedAt: "" };
    const calls = mockApi(({ method }) => ({ body: method === "POST" ? done({ pullRequest }) : done() }));
    render(<RunView id={ID} onChange={noop} />);
    fireEvent.click(await screen.findByRole("button", { name: "Commit and push" }));
    const link = (await screen.findByRole("link", { name: /pull request page/ })) as HTMLAnchorElement;
    expect(link.href).toBe(pullRequest.compareUrl);
    expect(link.rel).toBe("noopener noreferrer");
    expect(calls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual([`/api/runs/${ID}/publish`]);
  });

  it("shows git's error when the push fails", async () => {
    mockApi(({ method }) => (method === "POST" ? { status: 502, body: { error: "git push failed: permission denied" } } : { body: done() }));
    render(<RunView id={ID} onChange={noop} />);
    fireEvent.click(await screen.findByRole("button", { name: "Commit and push" }));
    expect(await screen.findByText(/permission denied/)).toBeTruthy();
  });
});

describe("RunView: time and cost", () => {
  const stage = { calls: 2, inputTokens: 12_000, outputTokens: 900, durationMs: 4200, costUsd: 0.07 };
  const usage = { stages: [{ stage: "explore", ...stage }], total: stage };

  it("shows estimated cost for Claude runs only", async () => {
    mockApi(() => ({ body: makeRun("COMPLETED", { mode: "claude" }) }), usage);
    const { unmount } = render(<RunView id={ID} onChange={noop} />);
    expect((await screen.findAllByText("$0.07")).length).toBe(2);
    unmount();

    mockApi(() => ({ body: makeRun("COMPLETED") }), usage);
    render(<RunView id={ID} onChange={noop} />);
    expect(await screen.findByText(/no AI was called/)).toBeTruthy();
    expect(screen.queryByText("$0.07")).toBeNull();
  });
});
