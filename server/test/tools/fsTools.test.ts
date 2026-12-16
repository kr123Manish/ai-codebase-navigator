import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BinaryFileError, FsTools, NotAFileError } from "../../src/tools/fsTools.js";
import { WorkspaceGuard, WorkspaceViolationError } from "../../src/tools/workspaceGuard.js";

let sandbox: string;
let workspace: string;
let tools: FsTools;

beforeEach(async () => {
  sandbox = await mkdtemp(path.join(tmpdir(), "navigator-fs-"));
  workspace = path.join(sandbox, "repo");
  const outside = path.join(sandbox, "outside");
  await mkdir(path.join(workspace, "src", "routes"), { recursive: true });
  await mkdir(path.join(workspace, "node_modules", "lib"), { recursive: true });
  await mkdir(path.join(workspace, ".git"), { recursive: true });
  await mkdir(outside);

  await writeFile(path.join(workspace, "README.md"), "# Demo\nInvoice service\n");
  await writeFile(path.join(workspace, "src", "index.ts"), "import { invoices } from './routes/invoices';\n");
  await writeFile(
    path.join(workspace, "src", "routes", "invoices.ts"),
    "export function listInvoices() {}\nexport function createInvoice() {}\n",
  );
  await writeFile(path.join(workspace, ".env"), "INVOICE_API_KEY=sk-should-never-be-seen\n");
  await writeFile(path.join(workspace, ".git", "config"), "[remote] invoice\n");
  await writeFile(path.join(workspace, "node_modules", "lib", "index.js"), "// invoice lib\n");
  await writeFile(path.join(workspace, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01]));
  await writeFile(path.join(outside, "leak.ts"), "export const invoiceSecret = 1;\n");
  await symlink(outside, path.join(workspace, "linked"), "junction");

  tools = new FsTools(await WorkspaceGuard.create(workspace));
});

afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true });
});

describe("FsTools.listFiles", () => {
  it("lists the tree sorted, hiding denied paths and symlinks", async () => {
    const { entries, truncated } = await tools.listFiles();
    expect(truncated).toBe(false);
    expect(entries.map((e) => e.path)).toEqual([
      "logo.png",
      "README.md",
      "src",
      "src/index.ts",
      "src/routes",
      "src/routes/invoices.ts",
    ]);
  });

  it("respects maxDepth", async () => {
    const { entries } = await tools.listFiles(".", { maxDepth: 1 });
    expect(entries.map((e) => e.path)).toEqual(["logo.png", "README.md", "src"]);
  });

  it("truncates at maxListEntries", async () => {
    const small = new FsTools(await WorkspaceGuard.create(workspace), { maxListEntries: 2 });
    const { entries, truncated } = await small.listFiles();
    expect(entries).toHaveLength(2);
    expect(truncated).toBe(true);
  });

  it("refuses to list outside the workspace or a denied directory", async () => {
    await expect(tools.listFiles("..")).rejects.toBeInstanceOf(WorkspaceViolationError);
    await expect(tools.listFiles("node_modules")).rejects.toBeInstanceOf(WorkspaceViolationError);
  });
});

describe("FsTools.readFile", () => {
  it("reads a whole file and reports line counts", async () => {
    const r = await tools.readFile("src/routes/invoices.ts");
    expect(r).toMatchObject({ path: "src/routes/invoices.ts", startLine: 1, endLine: 2, totalLines: 2, truncated: false });
    expect(r.content).toBe("export function listInvoices() {}\nexport function createInvoice() {}");
  });

  it("reads a line range and clamps out-of-range values", async () => {
    expect((await tools.readFile("src/routes/invoices.ts", { startLine: 2, endLine: 99 })).content).toBe(
      "export function createInvoice() {}",
    );
  });

  it("truncates large files at maxReadBytes", async () => {
    await writeFile(path.join(workspace, "big.txt"), "x".repeat(5000));
    const small = new FsTools(await WorkspaceGuard.create(workspace), { maxReadBytes: 100 });
    const r = await small.readFile("big.txt");
    expect(r.truncated).toBe(true);
    expect(r.content).toHaveLength(100);
  });

  it("refuses binary files, directories, secrets and paths outside", async () => {
    await expect(tools.readFile("logo.png")).rejects.toBeInstanceOf(BinaryFileError);
    await expect(tools.readFile("src")).rejects.toBeInstanceOf(NotAFileError);
    await expect(tools.readFile(".env")).rejects.toBeInstanceOf(WorkspaceViolationError);
    await expect(tools.readFile("linked/leak.ts")).rejects.toBeInstanceOf(WorkspaceViolationError);
  });
});

describe("FsTools.searchText", () => {
  it("finds case-insensitive literal matches only in allowed text files", async () => {
    const { matches, truncated } = await tools.searchText("INVOICE");
    expect(truncated).toBe(false);
    // Not found: .env, .git/config, node_modules, the binary, and the junction to outside/leak.ts.
    expect(matches.map((m) => `${m.path}:${m.line}`)).toEqual([
      "README.md:2",
      "src/index.ts:1",
      "src/routes/invoices.ts:1",
      "src/routes/invoices.ts:2",
    ]);
  });

  it("treats regex metacharacters literally", async () => {
    await writeFile(path.join(workspace, "regex.txt"), "a+b\naab\n");
    const { matches } = await tools.searchText("a+b");
    expect(matches.map((m) => m.text)).toEqual(["a+b"]);
  });

  it("truncates at maxSearchMatches", async () => {
    const small = new FsTools(await WorkspaceGuard.create(workspace), { maxSearchMatches: 1 });
    const { matches, truncated } = await small.searchText("invoice");
    expect(matches).toHaveLength(1);
    expect(truncated).toBe(true);
  });

  it("rejects queries that are too short or too long", async () => {
    await expect(tools.searchText("a")).rejects.toBeInstanceOf(RangeError);
    await expect(tools.searchText("x".repeat(201))).rejects.toBeInstanceOf(RangeError);
  });
});
