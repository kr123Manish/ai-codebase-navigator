import { cp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { Git } from "../tools/git.js";

/**
 * Creates a fresh git repository from examples/sample-repo for demo runs, replacing any earlier copy.
 * The copy lives in demo-workspace/ (git-ignored), never in the examples folder itself.
 */
export async function setupDemoRepo(sampleRepoDir: string, demoDir: string): Promise<{ workspaceRoot: string; ticket: string }> {
  const target = path.join(demoDir, "invoice-service");
  await rm(target, { recursive: true, force: true });
  await cp(sampleRepoDir, target, { recursive: true });
  const git = await Git.open(target);
  await git.initWithCommit("Initial invoice-service");
  const ticket = await readFile(path.join(sampleRepoDir, "..", "tickets", "INV-42.md"), "utf8");
  return { workspaceRoot: target, ticket };
}
