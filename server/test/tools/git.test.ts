import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Git, GitError } from "../../src/tools/git.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "navigator-git-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("Git", () => {
  // Regression: an unread input pipe used to crash the process with EPIPE when git exited quickly (seen on Linux CI).
  it("survives many quick git calls that never read their input", async () => {
    const git = await Git.open(dir);
    const results = await Promise.all(Array.from({ length: 100 }, () => git.isRepo()));
    expect(results.every((r) => r === false)).toBe(true);
  });

  it("commits with a message from stdin, and reports git's own errors", async () => {
    execFileSync("git", ["init", "-q", "-b", "main", dir]);
    const git = await Git.open(dir);
    await writeFile(path.join(dir, "a.txt"), "a");
    const commit = await git.commitFiles(["a.txt"], "Title line\n\nBody with `backticks` and $dollar");
    expect(execFileSync("git", ["-C", dir, "log", "-1", "--format=%H%n%B"], { encoding: "utf8" })).toBe(
      `${commit}\nTitle line\n\nBody with \`backticks\` and $dollar\n\n`,
    );
    await expect(git.pushBranch("origin", "main")).rejects.toBeInstanceOf(GitError);
  });
});
