import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CommandNotAllowedError,
  CommandRunner,
  resolveExecutable,
  scrubEnv,
  type CommandSpec,
} from "../../src/tools/commandRunner.js";
import { WorkspaceGuard } from "../../src/tools/workspaceGuard.js";

let dir: string;
let guard: WorkspaceGuard;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "navigator-cmd-"));
  guard = await WorkspaceGuard.create(dir);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const node = (id: string, code: string, timeoutMs?: number): CommandSpec => ({
  id,
  executable: "node",
  args: ["-e", code],
  ...(timeoutMs === undefined ? {} : { timeoutMs }),
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("CommandRunner: allowlist", () => {
  it("refuses ids that are not on the allowlist", async () => {
    const runner = new CommandRunner([node("ok", "1")]);
    await expect(runner.run("rm -rf /", guard)).rejects.toBeInstanceOf(CommandNotAllowedError);
    await expect(runner.run("ok && del *", guard)).rejects.toBeInstanceOf(CommandNotAllowedError);
  });

  it("rejects duplicate ids in config", () => {
    expect(() => new CommandRunner([node("a", "1"), node("a", "2")])).toThrow(/duplicate/);
  });
});

describe("CommandRunner: execution", () => {
  it("captures stdout, stderr and exit code, and runs in the workspace root", async () => {
    const runner = new CommandRunner([
      node("ok", "console.log(process.cwd()); console.error('warn'); process.exit(0)"),
      node("fails", "console.log('1 test failed'); process.exit(3)"),
    ]);
    const ok = await runner.run("ok", guard);
    expect(ok).toMatchObject({ exitCode: 0, timedOut: false, stderr: "warn\n", stdoutTruncated: false });
    expect(path.resolve(ok.stdout.trim()).toLowerCase()).toBe(guard.root.toLowerCase());

    const failed = await runner.run("fails", guard);
    expect(failed).toMatchObject({ exitCode: 3, timedOut: false, stdout: "1 test failed\n" });
  });

  it("does not interpret shell syntax in args", async () => {
    const runner = new CommandRunner([
      { id: "echo", executable: "node", args: ["-e", "console.log(process.argv.slice(1).join('|'))", "a && b", "$(x)"] },
    ]);
    expect((await runner.run("echo", guard)).stdout.trim()).toBe("a && b|$(x)");
  });

  it("caps output and marks it truncated", async () => {
    const runner = new CommandRunner([node("loud", "process.stdout.write('x'.repeat(50000))")], {
      maxOutputBytes: 1000,
    });
    const r = await runner.run("loud", guard);
    expect(r.stdout).toHaveLength(1000);
    expect(r.stdoutTruncated).toBe(true);
  });

  it("kills a hanging command, including its child processes, at the timeout", async () => {
    const parent = [
      "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "console.log(c.pid);",
      "setInterval(() => {}, 1000);",
    ].join("\n");
    const runner = new CommandRunner([node("hang", parent, 1500)]);
    const r = await runner.run("hang", guard);
    expect(r.timedOut).toBe(true);
    expect(r.durationMs).toBeLessThan(10_000);

    const grandchild = Number(r.stdout.trim());
    expect(grandchild).toBeGreaterThan(0);
    await new Promise((res) => setTimeout(res, 500));
    expect(isAlive(grandchild)).toBe(false);
  }, 20_000);

  it("runs npm without a shell (Windows .cmd problem)", async () => {
    const runner = new CommandRunner([{ id: "npm-version", executable: "npm", args: ["--version"] }]);
    const r = await runner.run("npm-version", guard);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  }, 30_000);
});

describe("CommandRunner: environment scrubbing", () => {
  const env = {
    PATH: "/usr/bin",
    ANTHROPIC_API_KEY: "sk-ant-fake",
    GITHUB_TOKEN: "ghp_fake",
    DB_PASSWORD: "hunter2",
    AWS_SECRET_ACCESS_KEY: "fake",
    npm_config_registry: "https://evil.example",
    HOME: "/home/me",
  };

  it("removes credential-like and npm_* variables, keeps the rest, sets CI", () => {
    expect(scrubEnv(env)).toEqual({ PATH: "/usr/bin", HOME: "/home/me", CI: "1" });
  });

  it("the child process cannot see the API key", async () => {
    const runner = new CommandRunner([node("env", "console.log(JSON.stringify(Object.keys(process.env)))")], {
      baseEnv: { ...process.env, ANTHROPIC_API_KEY: "sk-ant-fake", MY_SERVICE_TOKEN: "t" },
    });
    const keys: string[] = JSON.parse((await runner.run("env", guard)).stdout);
    expect(keys).not.toContain("ANTHROPIC_API_KEY");
    expect(keys).not.toContain("MY_SERVICE_TOKEN");
    expect(keys).toContain("CI");
  });

  it("resolves npm and npx to node plus a JS entry point, never a .cmd file", () => {
    for (const exe of ["npm", "npx"] as const) {
      const { file, prefixArgs } = resolveExecutable(exe);
      expect(file).toBe(process.execPath);
      expect(prefixArgs[0]).toMatch(/np[mx]-cli\.js$/);
    }
  });
});
