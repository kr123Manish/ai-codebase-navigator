import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyWrites, prepareEdits, type ApprovedChange, type Edit } from "../../src/tools/editApplier.js";
import { WorkspaceGuard } from "../../src/tools/workspaceGuard.js";

let root: string;
let guard: WorkspaceGuard;
const approved: ApprovedChange[] = [
  { path: "src/a.js", action: "modify" },
  { path: "src/new.js", action: "create" },
];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "navigator-edit-"));
  await mkdir(path.join(root, "src"));
  await writeFile(path.join(root, "src", "a.js"), "const a = 1;\nconst b = 2;\n");
  await writeFile(path.join(root, "src", "other.js"), "x\n");
  await writeFile(path.join(root, ".env"), "SECRET=1\n");
  guard = await WorkspaceGuard.create(root);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const prepare = (edits: Edit[]) => prepareEdits(edits, { guard, approved });
const read = (rel: string) => readFile(path.join(root, rel), "utf8");

describe("prepareEdits: allowed changes", () => {
  it("replaces exactly once and creates new files", async () => {
    const r = await prepare([
      { kind: "replace", path: "src/a.js", search: "const b = 2;", replace: "const b = 3;" },
      { kind: "create", path: "src/new.js", content: "export {};\n" },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.untouched).toEqual([]);
    await applyWrites(r.writes);
    expect(await read("src/a.js")).toBe("const a = 1;\nconst b = 3;\n");
    expect(await read("src/new.js")).toBe("export {};\n");
  });

  it("applies several edits to one file in order, including edits to a file created in the same batch", async () => {
    const r = await prepare([
      { kind: "replace", path: "src/a.js", search: "const a = 1;", replace: "const a = 10;" },
      { kind: "replace", path: "src/a.js", search: "const a = 10;\n", replace: "const a = 10;\nconst c = 0;\n" },
      { kind: "create", path: "src/new.js", content: "let x = 1;\n" },
      { kind: "replace", path: "src/new.js", search: "let x = 1;", replace: "let x = 2;" },
    ]);
    expect(r.ok && r.writes.find((w) => w.relative === "src/a.js")?.content).toBe("const a = 10;\nconst c = 0;\nconst b = 2;\n");
    expect(r.ok && r.writes.find((w) => w.relative === "src/new.js")?.content).toBe("let x = 2;\n");
  });

  it("matches LF search text against a CRLF file and keeps CRLF", async () => {
    await writeFile(path.join(root, "src", "a.js"), "const a = 1;\r\nconst b = 2;\r\n");
    const r = await prepare([{ kind: "replace", path: "src/a.js", search: "const a = 1;\nconst b = 2;", replace: "const a = 1;\nconst b = 5;" }]);
    expect(r.ok && r.writes[0]?.content).toBe("const a = 1;\r\nconst b = 5;\r\n");
  });

  it("reports approved files that were not edited", async () => {
    const r = await prepare([{ kind: "replace", path: "src/a.js", search: "const a", replace: "let a" }]);
    expect(r.ok && r.untouched).toEqual(["src/new.js"]);
  });

  it("does not treat $ patterns in the replacement specially", async () => {
    const r = await prepare([{ kind: "replace", path: "src/a.js", search: "const a = 1;", replace: "const a = '$&$1';" }]);
    expect(r.ok && r.writes[0]?.content).toContain("const a = '$&$1';");
  });
});

describe("prepareEdits: rejected changes (nothing is written)", () => {
  it.each<[string, Edit, RegExp]>([
    ["file outside the approved plan", { kind: "replace", path: "src/other.js", search: "x", replace: "y" }, /not in the approved plan/],
    ["secret file", { kind: "create", path: ".env", content: "KEY=stolen" }, /not allowed \(denied_path\)/],
    ["path traversal", { kind: "create", path: "../escape.js", content: "x" }, /not allowed \(outside_workspace\)/],
    ["search text that is missing", { kind: "replace", path: "src/a.js", search: "const z", replace: "x" }, /not found/],
    ["ambiguous search text", { kind: "replace", path: "src/a.js", search: "const", replace: "let" }, /matches 2 times/],
    ["create on a file the plan says to modify", { kind: "create", path: "src/a.js", content: "x" }, /modified, not created/],
    ["replace on a file that must be created", { kind: "replace", path: "src/new.js", search: "x", replace: "y" }, /must be created/],
  ])("rejects %s", async (_label, edit, message) => {
    const r = await prepare([edit]);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.join("\n")).toMatch(message);
  });

  it("is all-or-nothing: one bad edit means no file is written", async () => {
    const r = await prepare([
      { kind: "replace", path: "src/a.js", search: "const a = 1;", replace: "changed" },
      { kind: "replace", path: "src/other.js", search: "x", replace: "y" },
    ]);
    expect(r.ok).toBe(false);
    expect(await read("src/a.js")).toBe("const a = 1;\nconst b = 2;\n");
  });
});
