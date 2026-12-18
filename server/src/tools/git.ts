import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { scrubEnv } from "./commandRunner.js";

export class GitError extends Error {
  override readonly name = "GitError";
  constructor(
    readonly args: readonly string[],
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(`git ${args.join(" ")} failed (exit ${exitCode}): ${stderr.trim().slice(0, 500)}`);
  }
}

const IDENTITY = ["-c", "user.name=AI Codebase Navigator", "-c", "user.email=navigator@localhost"];

/**
 * Fixed git operations in a target repository. The LLM never chooses git arguments.
 *
 * Every call disables hooks and fsmonitor, because both would run programs configured in the target repo
 * (e.g. a post-checkout hook on `git switch`). No shell is involved.
 */
export class Git {
  private constructor(
    readonly cwd: string,
    private readonly safety: readonly string[],
  ) {}

  static async open(cwd: string): Promise<Git> {
    const noHooksDir = path.join(tmpdir(), "navigator-no-hooks");
    await mkdir(noHooksDir, { recursive: true });
    return new Git(cwd, ["-c", `core.hooksPath=${noHooksDir}`, "-c", "core.fsmonitor=false"]);
  }

  async isRepo(): Promise<boolean> {
    const r = await this.run(["rev-parse", "--is-inside-work-tree"], true);
    return r.code === 0 && r.stdout.trim() === "true";
  }

  async isClean(): Promise<boolean> {
    return (await this.run(["status", "--porcelain"])).stdout.trim() === "";
  }

  async currentBranch(): Promise<string> {
    return (await this.run(["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  }

  async headCommit(): Promise<string> {
    return (await this.run(["rev-parse", "HEAD"])).stdout.trim();
  }

  async branchExists(name: string): Promise<boolean> {
    return (await this.run(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], true)).code === 0;
  }

  async createBranch(name: string): Promise<void> {
    if (!/^[\w./-]+$/.test(name) || name.includes("..")) throw new Error(`unsafe branch name: ${name}`);
    await this.run(["switch", "-c", name]);
  }

  /**
   * Diff of the given files against HEAD, including new files (marked intent-to-add first). Limited to files the
   * tool wrote, so anything a test run leaves behind never appears as part of the change.
   */
  async diffAgainstHead(paths: readonly string[]): Promise<{ diff: string; stat: string }> {
    if (paths.length === 0) return { diff: "", stat: "" };
    const literal = "--literal-pathspecs"; // file names are never treated as patterns
    await this.run([literal, "add", "--intent-to-add", "--", ...paths]);
    const stat = (await this.run([literal, "diff", "HEAD", "--stat", "--", ...paths])).stdout;
    const diff = (await this.run([literal, "diff", "HEAD", "--", ...paths])).stdout;
    return { diff, stat };
  }

  /** URL of a remote, or null if it does not exist. */
  async remoteUrl(name: string): Promise<string | null> {
    const r = await this.run(["remote", "get-url", name], true);
    return r.code === 0 ? r.stdout.trim() : null;
  }

  /**
   * Commits exactly these files. Uses the developer's git identity; the tool's own name only if none is set.
   * Hooks stay disabled, as for every call (D-009).
   */
  async commitFiles(paths: readonly string[], message: string): Promise<string> {
    const hasIdentity = (await this.run(["config", "user.email"], true)).stdout.trim() !== "";
    await this.run(["--literal-pathspecs", "add", "--", ...paths]);
    await this.run([...(hasIdentity ? [] : IDENTITY), "commit", "--file=-", "--", ...paths], false, message);
    return this.headCommit();
  }

  /** Pushes one branch to a remote, using the developer's normal git credentials. */
  async pushBranch(remote: string, branch: string): Promise<void> {
    if (!/^[\w./-]+$/.test(branch) || branch.includes("..")) throw new Error(`unsafe branch name: ${branch}`);
    await this.run(["push", "--set-upstream", remote, `refs/heads/${branch}:refs/heads/${branch}`], false, undefined, 120_000);
  }

  /** Used only to build the demo repository. */
  async initWithCommit(message: string): Promise<void> {
    await this.run(["init", "-b", "main"]);
    await this.run(["add", "-A"]);
    await this.run([...IDENTITY, "commit", "-m", message]);
  }

  private run(
    args: string[],
    allowFail = false,
    stdin?: string,
    timeoutMs?: number,
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const fullArgs = [...this.safety, ...args];
    return new Promise((resolve, reject) => {
      const child = spawn("git", fullArgs, {
        cwd: this.cwd,
        shell: false,
        windowsHide: true,
        env: { ...scrubEnv(process.env), GIT_TERMINAL_PROMPT: "0" },
        stdio: ["pipe", "pipe", "pipe"],
        ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
      });
      // git may exit before reading its input. Writing then fails with EPIPE; the exit code already says whether
      // git succeeded, so that one error is expected here. Any other stream error fails the call.
      child.stdin.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code !== "EPIPE") reject(err);
      });
      if (stdin === undefined) child.stdin.end();
      else child.stdin.end(stdin);
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on("data", (c: Buffer) => out.push(c));
      child.stderr.on("data", (c: Buffer) => err.push(c));
      child.once("error", reject);
      child.once("close", (code) => {
        const result = { code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") };
        if (code !== 0 && !allowFail) reject(new GitError(args, code, result.stderr));
        else resolve(result);
      });
    });
  }
}
