import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { WorkspaceGuard } from "./workspaceGuard.js";

/** Programs a command may start. Anything else (bash, cmd, powershell, curl, git push…) cannot be expressed. */
export type Executable = "node" | "npm" | "npx";

/** One allowlisted command. Ids and args come from server config, never from the LLM or the ticket. */
export interface CommandSpec {
  id: string;
  executable: Executable;
  args: readonly string[];
  timeoutMs?: number;
}

export interface CommandResult {
  commandId: string;
  /** Human-readable command line, for reports only (it was never run through a shell). */
  display: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

/** The part of a result that describes the outcome; enough for prompts and reports. */
export type CommandOutcome = Pick<CommandResult, "commandId" | "display" | "exitCode" | "timedOut" | "stdout" | "stderr">;

export interface CommandRunnerOptions {
  defaultTimeoutMs?: number;
  /** Per stream. Output beyond this is dropped (the beginning is kept). */
  maxOutputBytes?: number;
  /** Environment the child env is derived from; defaults to process.env. Injectable for tests. */
  baseEnv?: NodeJS.ProcessEnv;
}

export class CommandNotAllowedError extends Error {
  override readonly name = "CommandNotAllowedError";
  constructor(readonly commandId: string) {
    super(`command is not on the allowlist: ${JSON.stringify(commandId)}`);
  }
}

export class ExecutableNotFoundError extends Error {
  override readonly name = "ExecutableNotFoundError";
}

/** Environment variable names that look like credentials. They are removed before the target repo's code runs. */
const SECRET_ENV_NAME = /(key|token|secret|passw(or)?d|credential|auth|cookie|session)/i;

/**
 * Runs allowlisted verification commands (tests, typecheck) in the target workspace.
 *
 * - `spawn` without a shell: no `&&`, pipes, globbing or quoting tricks are possible.
 * - The child gets a scrubbed environment: no API keys/tokens, no npm_* settings inherited from our own process.
 * - Hard timeout kills the whole process tree (test runners start worker processes).
 * - stdout/stderr are capped so a runaway test cannot fill memory or the LLM context.
 */
export class CommandRunner {
  private readonly specs: ReadonlyMap<string, CommandSpec>;
  private readonly defaultTimeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly baseEnv: NodeJS.ProcessEnv;

  constructor(allowlist: readonly CommandSpec[], options: CommandRunnerOptions = {}) {
    const specs = new Map<string, CommandSpec>();
    for (const spec of allowlist) {
      if (specs.has(spec.id)) throw new Error(`duplicate command id in allowlist: ${spec.id}`);
      specs.set(spec.id, spec);
    }
    this.specs = specs;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 180_000;
    this.maxOutputBytes = options.maxOutputBytes ?? 200_000;
    this.baseEnv = options.baseEnv ?? process.env;
  }

  allowedIds(): string[] {
    return [...this.specs.keys()];
  }

  /** Runs the command with id `commandId` in the workspace root. A non-zero exit is a result, not an error. */
  async run(commandId: string, workspace: WorkspaceGuard): Promise<CommandResult> {
    const spec = this.specs.get(commandId);
    if (!spec) throw new CommandNotAllowedError(commandId);

    const { file, prefixArgs } = resolveExecutable(spec.executable, this.baseEnv);
    const args = [...prefixArgs, ...spec.args];
    const timeoutMs = spec.timeoutMs ?? this.defaultTimeoutMs;
    const started = performance.now();

    return new Promise<CommandResult>((resolve, reject) => {
      const child = spawn(file, args, {
        cwd: workspace.root,
        env: scrubEnv(this.baseEnv),
        shell: false,
        windowsHide: true,
        // On POSIX, a new process group lets us kill the whole tree with process.kill(-pid).
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });

      const stdout = new CappedBuffer(this.maxOutputBytes);
      const stderr = new CappedBuffer(this.maxOutputBytes);
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child.pid);
      }, timeoutMs);

      child.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once("close", (exitCode, signal) => {
        clearTimeout(timer);
        resolve({
          commandId,
          display: [spec.executable, ...spec.args].join(" "),
          exitCode,
          signal,
          timedOut,
          durationMs: Math.round(performance.now() - started),
          stdout: stdout.text(),
          stderr: stderr.text(),
          stdoutTruncated: stdout.truncated,
          stderrTruncated: stderr.truncated,
        });
      });
    });
  }
}

/** Copy of the environment without credential-like variables and without npm's own config variables. */
export function scrubEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (SECRET_ENV_NAME.test(name)) continue;
    if (/^npm_/i.test(name)) continue;
    clean[name] = value;
  }
  clean.CI = "1"; // test runners: no watch mode, no interactive prompts
  return clean;
}

/**
 * Maps an executable name to "node + script". npm and npx are started as `node npm-cli.js`, because on Windows
 * they are .cmd files, and Node refuses to spawn .cmd files without a shell (CVE-2024-27980 fix).
 */
export function resolveExecutable(
  executable: Executable,
  env: NodeJS.ProcessEnv = process.env,
): { file: string; prefixArgs: string[] } {
  if (executable === "node") return { file: process.execPath, prefixArgs: [] };

  const script = executable === "npm" ? "npm-cli.js" : "npx-cli.js";
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    env.npm_execpath ? path.join(path.dirname(env.npm_execpath), script) : undefined,
    path.join(nodeDir, "node_modules", "npm", "bin", script), // Windows installer layout
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", script), // POSIX layout
  ];
  const found = candidates.find((c): c is string => c !== undefined && existsSync(c));
  if (!found) throw new ExecutableNotFoundError(`could not locate ${script} next to ${process.execPath}`);
  return { file: process.execPath, prefixArgs: [found] };
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === "win32") {
    // taskkill /T kills child processes too; spawned directly, no shell.
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {
      // Process already gone; nothing else to do. The "close" handler still reports timedOut.
    });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // ESRCH: the process group already exited.
  }
}

class CappedBuffer {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  truncated = false;

  constructor(private readonly max: number) {}

  push(chunk: Buffer): void {
    const room = this.max - this.size;
    if (room <= 0) {
      this.truncated = true;
      return;
    }
    const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
    if (part.length < chunk.length) this.truncated = true;
    this.chunks.push(part);
    this.size += part.length;
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}
