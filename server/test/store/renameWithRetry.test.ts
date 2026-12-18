import { describe, expect, it } from "vitest";
import { renameWithRetry } from "../../src/store/renameWithRetry.js";

/** A rename that fails `failures` times with `code`, then succeeds. */
function flaky(failures: number, code: string) {
  const state = { calls: 0 };
  const renameFn = async () => {
    if (state.calls++ < failures) throw Object.assign(new Error(code), { code });
  };
  return { state, renameFn };
}

describe("renameWithRetry", () => {
  it.each(["EPERM", "EACCES", "EBUSY"])("retries %s until it succeeds", async (code) => {
    const { state, renameFn } = flaky(2, code);
    await renameWithRetry("a", "b", { renameFn, delaysMs: [0, 0, 0] });
    expect(state.calls).toBe(3);
  });

  it("gives up after the last delay and throws the real error", async () => {
    const { state, renameFn } = flaky(99, "EPERM");
    await expect(renameWithRetry("a", "b", { renameFn, delaysMs: [0, 0] })).rejects.toMatchObject({ code: "EPERM" });
    expect(state.calls).toBe(3);
  });

  it("does not retry other errors", async () => {
    const { state, renameFn } = flaky(1, "ENOENT");
    await expect(renameWithRetry("a", "b", { renameFn, delaysMs: [0, 0] })).rejects.toMatchObject({ code: "ENOENT" });
    expect(state.calls).toBe(1);
  });
});
