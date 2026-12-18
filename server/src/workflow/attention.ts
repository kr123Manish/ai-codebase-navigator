import type { Review } from "../stages/review.js";
import type { CommandResult } from "../tools/commandRunner.js";

/**
 * Reasons why a finished change must go to the developer instead of being marked COMPLETED.
 * Deterministic on purpose: failed tests always need a decision, even if the AI reviewer says "looks_good".
 */
export function attentionReasons(verification: readonly CommandResult[], review: Review): string[] {
  const reasons: string[] = [];
  if (verification.length === 0) reasons.push("No verification commands ran, so nothing proves the change works.");
  for (const r of verification) {
    if (r.timedOut) reasons.push(`${r.display} timed out.`);
    else if (r.exitCode !== 0) reasons.push(`${r.display} failed (exit ${r.exitCode}).`);
  }
  if (review.verdict !== "looks_good") reasons.push(`The AI reviewer's verdict is "${review.verdict.replace("_", " ")}".`);
  return reasons;
}
