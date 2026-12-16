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

  /** Diff of the working tree against HEAD, including new files (marked intent-to-add first). */
  async diffAgainstHead(): Promise<{ diff: string; stat: string }> {
    await this.run(["add", "--intent-to-add", "--", "."]);
    const stat = (await this.run(["diff", "HEAD", "--stat"])).stdout;
    const diff = (await this.run(["diff", "HEAD"])).stdout;
    return { diff, stat };
  }

  /** Used only to build the demo repository. */
  async initWithCommit(message: string): Promise<void> {
    await this.run(["init", "-b", "main"]);
    await this.run(["add", "-A"]);
    await this.run([...IDENTITY, "commit", "-m", message]);
  }

  private run(args: string[], allowFail = false): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const fullArgs = [...this.safety, ...args];
    return new Promise((resolve, reject) => {
      const child = spawn("git", fullArgs, {
        cwd: this.cwd,
        shell: false,
        windowsHide: true,
        env: { ...scrubEnv(process.env), GIT_TERMINAL_PROMPT: "0" },
        stdio: ["ignore", "pipe", "pipe"],
      });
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
