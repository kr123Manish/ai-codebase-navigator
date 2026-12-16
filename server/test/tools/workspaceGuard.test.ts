import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkspaceGuard, WorkspaceViolationError, type ViolationReason } from "../../src/tools/workspaceGuard.js";

let sandbox: string; // temp dir holding both the workspace and an "outside" dir
let workspace: string;
let outside: string;
let guard: WorkspaceGuard;

beforeEach(async () => {
  sandbox = await mkdtemp(path.join(tmpdir(), "navigator-guard-"));
  workspace = path.join(sandbox, "repo");
  outside = path.join(sandbox, "outside");
  await mkdir(path.join(workspace, "src"), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(workspace, "src", "index.ts"), "export {};\n");
  await writeFile(path.join(workspace, "README.md"), "# repo\n");
  await writeFile(path.join(outside, "secret.txt"), "top secret\n");
  guard = await WorkspaceGuard.create(workspace);
});

afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true });
});

async function expectViolation(promise: Promise<unknown>, reason: ViolationReason): Promise<void> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(WorkspaceViolationError);
  expect((err as WorkspaceViolationError).reason).toBe(reason);
}

/** Directory junctions need no admin rights on Windows; file symlinks may, so those tests skip if refused. */
async function trySymlink(target: string, linkPath: string, type: "junction" | "file"): Promise<boolean> {
  try {
    await symlink(target, linkPath, type);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EPERM") return false;
    throw err;
  }
}

describe("WorkspaceGuard: allowed paths", () => {
  it("resolves existing files inside the workspace", async () => {
    const real = await guard.resolveExisting("src/index.ts");
    expect(guard.toRelative(real)).toBe("src/index.ts");
  });

  it("accepts harmless '..' that stays inside the workspace", async () => {
    const real = await guard.resolveExisting("src/../README.md");
    expect(guard.toRelative(real)).toBe("README.md");
  });

  it("allows writing a new file in a new subdirectory", async () => {
    const target = await guard.resolveForWrite("src/feature/new.ts");
    expect(guard.toRelative(target)).toBe("src/feature/new.ts");
  });

  it("does not mistake a file named '..foo' for a parent reference", async () => {
    await writeFile(path.join(workspace, "..foo"), "x");
    expect(guard.toRelative(await guard.resolveExisting("..foo"))).toBe("..foo");
  });
});

describe("WorkspaceGuard: path traversal and invalid input", () => {
  it.each(["../outside/secret.txt", "src/../../outside/secret.txt", "..\\outside\\secret.txt", ".."])(
    "rejects traversal %s",
    async (p) => {
      await expectViolation(guard.resolveExisting(p), "outside_workspace");
    },
  );

  it("rejects traversal for writes too, even if the target does not exist", async () => {
    await expectViolation(guard.resolveForWrite("../outside/new.txt"), "outside_workspace");
  });

  it("rejects an absolute path to a real file outside the workspace", async () => {
    await expectViolation(guard.resolveExisting(path.join(outside, "secret.txt")), "invalid_path");
  });

  it.each([
    "/etc/passwd",
    "C:\\Windows\\win.ini",
    "C:foo.txt",
    "\\\\server\\share\\file",
  ])("rejects absolute or drive path %s", async (p) => {
    await expectViolation(guard.resolveExisting(p), "invalid_path");
  });

  it.each(["", "   ", "src/index.ts\0.png"])("rejects empty or NUL-containing path %j", async (p) => {
    await expectViolation(guard.resolveExisting(p), "invalid_path");
  });

  it("reports missing files as not_found, not as allowed", async () => {
    await expectViolation(guard.resolveExisting("src/missing.ts"), "not_found");
  });
});

describe("WorkspaceGuard: deny-list", () => {
  it.each([
    ".env",
    ".env.local",
    ".ENV.Production",
    ".git/config",
    "node_modules/pkg/index.js",
    "packages/a/node_modules/x.js",
    "certs/server.pem",
    "deploy/private.KEY",
    "home/.ssh/id_rsa",
    "id_ed25519",
    ".npmrc",
    ".navigator/runs/1/audit.jsonl",
  ])("denies %s", async (p) => {
    await expectViolation(guard.resolveForWrite(p), "denied_path");
  });

  it("denies an existing .env file for reads", async () => {
    await writeFile(path.join(workspace, ".env"), "ANTHROPIC_API_KEY=sk-ant-fake\n");
    await expectViolation(guard.resolveExisting(".env"), "denied_path");
  });

  it("does not over-match ordinary names", () => {
    for (const p of ["src/environment.ts", "docs/keyboard.md", "src/git-utils.ts", "monkey.ts"]) {
      expect(guard.isDenied(p), p).toBe(false);
    }
  });
});

describe("WorkspaceGuard: symlink escapes", () => {
  it("rejects a directory junction pointing outside the workspace", async () => {
    await symlink(outside, path.join(workspace, "escape"), "junction");
    await expectViolation(guard.resolveExisting("escape/secret.txt"), "outside_workspace");
  });

  it("rejects writing a new file through a junction pointing outside", async () => {
    await symlink(outside, path.join(workspace, "escape"), "junction");
    await expectViolation(guard.resolveForWrite("escape/planted.txt"), "outside_workspace");
  });

  it("rejects an innocently named link that points at a denied file", async (ctx) => {
    await writeFile(path.join(workspace, ".env"), "SECRET=1\n");
    const ok = await trySymlink(path.join(workspace, ".env"), path.join(workspace, "config.txt"), "file");
    if (!ok) ctx.skip("file symlinks need Developer Mode or admin rights on Windows");
    await expectViolation(guard.resolveExisting("config.txt"), "denied_path");
  });

  it("rejects a file symlink pointing outside the workspace", async (ctx) => {
    const ok = await trySymlink(path.join(outside, "secret.txt"), path.join(workspace, "notes.txt"), "file");
    if (!ok) ctx.skip("file symlinks need Developer Mode or admin rights on Windows");
    await expectViolation(guard.resolveExisting("notes.txt"), "outside_workspace");
  });
});
