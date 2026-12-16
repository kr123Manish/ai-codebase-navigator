import type { CommandResult, CommandRunner } from "../tools/commandRunner.js";
import type { WorkspaceGuard } from "../tools/workspaceGuard.js";

/**
 * Runs the plan's verification commands (already checked against the allowlist by planValidator; the runner
 * checks again). A failing test is a result to report, not an error: the run continues to review.
 */
export async function runVerification(
  commandIds: readonly string[],
  runner: CommandRunner,
  guard: WorkspaceGuard,
  onResult?: (result: CommandResult) => void | Promise<void>,
): Promise<CommandResult[]> {
  const results: CommandResult[] = [];
  for (const id of commandIds) {
    const result = await runner.run(id, guard);
    results.push(result);
    await onResult?.(result);
  }
  return results;
}

export function verificationPassed(results: readonly CommandResult[]): boolean {
  return results.length > 0 && results.every((r) => r.exitCode === 0 && !r.timedOut);
}
