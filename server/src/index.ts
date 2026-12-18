import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { AnthropicLLMClient } from "./llm/anthropicClient.js";
import { DemoLLMClient } from "./llm/demoLLMClient.js";
import { RunStore } from "./store/runStore.js";
import { Orchestrator } from "./workflow/orchestrator.js";

const config = loadConfig();
const store = new RunStore(config.dataDir);
const claude = new AnthropicLLMClient({ model: config.model });
const scripted = { demo: new DemoLLMClient(), demo_repair: new DemoLLMClient(undefined, { firstAttemptFails: true }) };
const orchestrator = new Orchestrator({
  store,
  llmFor: (mode) => (mode === "claude" ? claude : scripted[mode]),
  commands: config.commands,
});

const app = createApp({
  api: { store, orchestrator, model: config.model, sampleRepoDir: config.sampleRepoDir, demoDir: config.demoDir },
  allowedOrigins: config.allowedOrigins,
  webDistDir: config.webDistDir,
});

// Requests wait until recovery is done. Recovery runs only once we own the port, so accidentally starting a second
// server (which exits with EADDRINUSE) cannot fail the first one's active runs.
const server = createServer((req, res) => void ready.then(() => app(req, res)));
const ready: Promise<void> = new Promise<void>((resolve) => server.once("listening", resolve)).then(recoverRuns);

// Loopback only: the API has no login and can write to local repositories.
server.listen(config.port, "127.0.0.1", () => {
  console.log(`navigator server listening on http://127.0.0.1:${config.port}`);
  if (existsSync(path.join(config.webDistDir, "index.html"))) {
    console.log(`web UI: http://127.0.0.1:${config.port}`);
  } else {
    console.log("web UI not built; run `npm run dev:web` (http://localhost:5173) or `npm start`");
  }
});

/** Never rejects: a problem with old runs must not stop the server from working. */
async function recoverRuns(): Promise<void> {
  try {
    const ids = await orchestrator.failInterruptedRuns();
    if (ids.length > 0) console.log(`marked ${ids.length} interrupted run(s) as FAILED: ${ids.join(", ")}`);
  } catch (err) {
    console.error("could not check for interrupted runs:", err);
  }
}
