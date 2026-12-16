import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_MODEL } from "./llm/llmClient.js";
import type { CommandSpec } from "./tools/commandRunner.js";

/** Repository root of the navigator itself (works from both server/src and server/dist). */
export const PROJECT_ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));

/**
 * Verification commands the planner may choose from. They run the target repo's own npm scripts
 * (which executes that repo's code: see PROJECT_STATE known risks). Never `npx <pkg>`, which could download code.
 */
export const DEFAULT_COMMANDS: readonly CommandSpec[] = [
  { id: "test", executable: "npm", args: ["test"], timeoutMs: 180_000 },
  { id: "typecheck", executable: "npm", args: ["run", "typecheck"], timeoutMs: 180_000 },
  { id: "lint", executable: "npm", args: ["run", "lint"], timeoutMs: 180_000 },
];

export interface AppConfig {
  port: number;
  model: string;
  dataDir: string;
  demoDir: string;
  sampleRepoDir: string;
  webDistDir: string;
  commands: readonly CommandSpec[];
  allowedOrigins: readonly string[];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = Number(env.PORT ?? 3001);
  return {
    port,
    model: env.NAVIGATOR_MODEL ?? DEFAULT_MODEL,
    dataDir: path.join(PROJECT_ROOT, ".navigator"),
    demoDir: path.join(PROJECT_ROOT, "demo-workspace"),
    sampleRepoDir: path.join(PROJECT_ROOT, "examples", "sample-repo"),
    webDistDir: path.join(PROJECT_ROOT, "web", "dist"),
    commands: DEFAULT_COMMANDS,
    // Browser pages from other sites must not be able to drive this local API (CSRF).
    allowedOrigins: [`http://localhost:${port}`, `http://127.0.0.1:${port}`, "http://localhost:5173", "http://127.0.0.1:5173"],
  };
}
