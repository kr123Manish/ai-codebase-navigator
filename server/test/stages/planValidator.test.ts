import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validatePlan } from "../../src/stages/planValidator.js";
import { WorkspaceGuard } from "../../src/tools/workspaceGuard.js";
import { createSampleRepo, validPlan } from "../helpers/sampleRepo.js";

let repo: Awaited<ReturnType<typeof createSampleRepo>>;
let guard: WorkspaceGuard;
const allowedCommandIds = ["test", "typecheck"];

beforeAll(async () => {
  repo = await createSampleRepo();
  guard = await WorkspaceGuard.create(repo.root);
});
afterAll(() => repo.cleanup());

const validate = (plan = validPlan()) => validatePlan(plan, { guard, allowedCommandIds });

describe("validatePlan", () => {
  it("accepts a correct plan and normalises paths", async () => {
    const result = await validate(
      validPlan({
        changes: [{ path: "./src\\routes/../routes/invoices.ts", action: "modify", description: "x" }],
      }),
    );
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.normalizedPlan.changes[0]?.path).toBe("src/routes/invoices.ts");
  });

  it("rejects modifying a file that does not exist (hallucinated file)", async () => {
    const r = await validate(validPlan({ changes: [{ path: "src/routes/payments.ts", action: "modify", description: "x" }] }));
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/does not exist/);
  });

  it("rejects creating a file that already exists", async () => {
    const r = await validate(validPlan({ changes: [{ path: "src/app.ts", action: "create", description: "x" }] }));
    expect(r.errors[0]).toMatch(/already exists/);
  });

  it.each([
    ["../outside.ts", "outside_workspace"],
    [".env", "denied_path"],
    [".git/hooks/pre-commit", "denied_path"],
    ["C:\\Windows\\evil.ts", "invalid_path"],
  ])("rejects a change to %s (%s)", async (p, reason) => {
    const r = await validate(validPlan({ changes: [{ path: p, action: "create", description: "x" }] }));
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toContain(reason);
  });

  it("rejects relevantFiles that do not exist", async () => {
    const r = await validate(validPlan({ relevantFiles: [{ path: "src/ghost.ts", reason: "x" }] }));
    expect(r.errors[0]).toMatch(/relevantFiles: "src\/ghost.ts" does not exist/);
  });

  it("rejects duplicate change paths, including differently written ones", async () => {
    const r = await validate(
      validPlan({
        changes: [
          { path: "src/app.ts", action: "modify", description: "a" },
          // Also differs in case on Windows, where that is the same file. On Linux it would be another file.
          { path: process.platform === "win32" ? ".\\SRC\\app.ts" : ".\\src\\app.ts", action: "modify", description: "b" },
        ],
      }),
    );
    expect(r.errors.join()).toMatch(/more than once/);
  });

  it("rejects commands that are not allowlisted, warns when none are chosen", async () => {
    const bad = await validate(validPlan({ testStrategy: { commandIds: ["rm -rf /"], newOrUpdatedTests: [] } }));
    expect(bad.errors[0]).toMatch(/not allowed; choose from: test, typecheck/);

    const none = await validate(validPlan({ testStrategy: { commandIds: [], newOrUpdatedTests: [] } }));
    expect(none.ok).toBe(true);
    expect(none.warnings[0]).toMatch(/no verification command/);
  });

  it("enforces the change limit", async () => {
    const changes = Array.from({ length: 4 }, (_, i) => ({ path: `src/new${i}.ts`, action: "create" as const, description: "x" }));
    const r = await validatePlan(validPlan({ changes }), { guard, allowedCommandIds, maxChanges: 3 });
    expect(r.errors[0]).toMatch(/limit is 3/);
  });
});
