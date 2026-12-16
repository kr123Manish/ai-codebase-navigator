import { existsSync } from "node:fs";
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
const demo = new DemoLLMClient();
const orchestrator = new Orchestrator({
  store,
  llmFor: (mode) => (mode === "demo" ? demo : claude),
  commands: config.commands,
});

const app = createApp({
  api: { store, orchestrator, model: config.model, sampleRepoDir: config.sampleRepoDir, demoDir: config.demoDir },
  allowedOrigins: config.allowedOrigins,
  webDistDir: config.webDistDir,
});

// Loopback only: the API has no login and can write to local repositories.
app.listen(config.port, "127.0.0.1", () => {
  console.log(`navigator server listening on http://127.0.0.1:${config.port}`);
  if (existsSync(path.join(config.webDistDir, "index.html"))) {
    console.log(`web UI: http://127.0.0.1:${config.port}`);
  } else {
    console.log("web UI not built; run `npm run dev:web` (http://localhost:5173) or `npm start`");
  }
});
