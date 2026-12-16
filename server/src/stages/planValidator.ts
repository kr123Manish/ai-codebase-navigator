import { stat } from "node:fs/promises";
import { WorkspaceViolationError, type WorkspaceGuard } from "../tools/workspaceGuard.js";
import type { Plan } from "./planSchema.js";

export interface PlanValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** The plan with every path normalised to the guard's workspace-relative form (only meaningful when ok). */
  normalizedPlan: Plan;
}

export interface PlanValidationOptions {
  guard: WorkspaceGuard;
  allowedCommandIds: readonly string[];
  maxChanges?: number;
}

/**
 * Deterministic checks on an LLM-produced plan. The plan's file list becomes the write scope after approval,
 * so everything here is a security check as much as a quality check.
 */
export async function validatePlan(plan: Plan, options: PlanValidationOptions): Promise<PlanValidationResult> {
  const { guard, allowedCommandIds } = options;
  const maxChanges = options.maxChanges ?? 15;
  const errors: string[] = [];
  const warnings: string[] = [];

  const relevantFiles: Plan["relevantFiles"] = [];
  for (const file of plan.relevantFiles) {
    const resolved = await checkExistingFile(guard, file.path);
    if (!resolved.ok) errors.push(`relevantFiles: ${resolved.error}`);
    else relevantFiles.push({ ...file, path: resolved.relative });
  }

  if (plan.changes.length > maxChanges) {
    errors.push(`plan has ${plan.changes.length} file changes; the limit is ${maxChanges}. Narrow the scope.`);
  }

  const seen = new Set<string>();
  const changes: Plan["changes"] = [];
  for (const change of plan.changes) {
    const resolved =
      change.action === "modify" ? await checkExistingFile(guard, change.path) : await checkNewFile(guard, change.path);
    if (!resolved.ok) {
      errors.push(`changes: ${resolved.error}`);
      continue;
    }
    const key = resolved.relative.toLowerCase(); // Windows paths are case-insensitive
    if (seen.has(key)) {
      errors.push(`changes: "${resolved.relative}" is listed more than once; merge the descriptions into one entry`);
      continue;
    }
    seen.add(key);
    changes.push({ ...change, path: resolved.relative });
  }

  const allowed = new Set(allowedCommandIds);
  for (const id of plan.testStrategy.commandIds) {
    if (!allowed.has(id)) {
      errors.push(`testStrategy: command "${id}" is not allowed; choose from: ${allowedCommandIds.join(", ") || "(none)"}`);
    }
  }
  if (plan.testStrategy.commandIds.length === 0) {
    warnings.push("testStrategy: no verification command selected; the change will not be tested automatically");
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    normalizedPlan: { ...plan, relevantFiles, changes },
  };
}

type PathCheck = { ok: true; relative: string } | { ok: false; error: string };

async function checkExistingFile(guard: WorkspaceGuard, path: string): Promise<PathCheck> {
  try {
    const real = await guard.resolveExisting(path);
    if (!(await stat(real)).isFile()) return { ok: false, error: `"${path}" is not a file` };
    return { ok: true, relative: guard.toRelative(real) };
  } catch (err) {
    if (err instanceof WorkspaceViolationError) {
      return {
        ok: false,
        error:
          err.reason === "not_found"
            ? `"${path}" does not exist (use action "create" for new files)`
            : `"${path}" is not allowed (${err.reason})`,
      };
    }
    throw err;
  }
}

async function checkNewFile(guard: WorkspaceGuard, path: string): Promise<PathCheck> {
  try {
    const target = await guard.resolveForWrite(path);
    const exists = await stat(target).then(
      () => true,
      () => false,
    );
    if (exists) return { ok: false, error: `"${path}" already exists (use action "modify")` };
    return { ok: true, relative: guard.toRelative(target) };
  } catch (err) {
    if (err instanceof WorkspaceViolationError) return { ok: false, error: `"${path}" is not allowed (${err.reason})` };
    throw err;
  }
}
