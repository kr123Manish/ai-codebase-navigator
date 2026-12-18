import { Router, type ErrorRequestHandler, type RequestHandler } from "express";
import { z } from "zod";
import { setupDemoRepo } from "../demo/demoRepo.js";
import { summariseUsage } from "../llm/usageSummary.js";
import { CorruptRunError, InvalidRunIdError, RUN_MODES, RunNotFoundError, type RunRecord, type RunStore } from "../store/runStore.js";
import { GitError } from "../tools/git.js";
import { WorkspaceViolationError } from "../tools/workspaceGuard.js";
import { Orchestrator, PublishError, WorkspaceError } from "../workflow/orchestrator.js";
import { IllegalTransitionError, allowedEvents } from "../workflow/stateMachine.js";

export interface ApiDeps {
  store: RunStore;
  orchestrator: Orchestrator;
  model: string;
  sampleRepoDir: string;
  demoDir: string;
}

const CreateRunBody = z.strictObject({
  ticket: z.string().trim().min(10, "ticket is too short").max(20_000),
  workspaceRoot: z.string().trim().min(1).max(500),
  mode: z.enum(RUN_MODES),
});
const RejectBody = z.strictObject({ feedback: z.string().trim().min(3, "feedback is required").max(5_000) });

const RepairBody = z.strictObject({ feedback: z.string().trim().max(5_000).default("") });

export function createApiRouter(deps: ApiDeps): Router {
  const { store, orchestrator } = deps;
  const router = Router();

  router.get("/config", (_req, res) => {
    res.json({ model: deps.model, modes: RUN_MODES, commandIds: orchestrator.commandIds });
  });

  router.post("/demo/setup", async (_req, res) => {
    res.json(await setupDemoRepo(deps.sampleRepoDir, deps.demoDir));
  });

  router.get("/runs", async (_req, res) => {
    const runs = await store.list();
    res.json(runs.map((r) => ({ id: r.id, createdAt: r.createdAt, state: r.workflow.state, mode: r.mode, title: firstLine(r.ticket) })));
  });

  router.post("/runs", async (req, res) => {
    const body = CreateRunBody.parse(req.body);
    const run = await orchestrator.createRun(body);
    res.status(201).json(view(run));
  });

  router.get("/runs/:id", async (req, res) => {
    res.json(view(await store.get(req.params.id)));
  });

  router.get("/runs/:id/audit", async (req, res) => {
    res.json(await store.readAudit(req.params.id));
  });

  router.post("/runs/:id/approve", async (req, res) => {
    res.json(view(await orchestrator.approve(req.params.id)));
  });

  router.post("/runs/:id/reject", async (req, res) => {
    const { feedback } = RejectBody.parse(req.body);
    res.json(view(await orchestrator.reject(req.params.id, feedback)));
  });

  router.post("/runs/:id/accept", async (req, res) => {
    res.json(view(await orchestrator.acceptAsIs(req.params.id)));
  });

  router.post("/runs/:id/repair", async (req, res) => {
    const { feedback } = RepairBody.parse(req.body ?? {});
    res.json(view(await orchestrator.requestRepair(req.params.id, feedback)));
  });

  router.post("/runs/:id/publish", async (req, res) => {
    res.json(view(await orchestrator.publish(req.params.id)));
  });

  router.get("/runs/:id/usage", async (req, res) => {
    res.json(summariseUsage(await store.readAudit(req.params.id)));
  });

  return router;
}

function view(run: RunRecord) {
  return { ...run, allowedEvents: allowedEvents(run.workflow.state, run.workflow.repairCount) };
}

function firstLine(s: string): string {
  return (s.split(/\r?\n/).find((l) => l.trim() !== "") ?? "").slice(0, 120);
}

/** Rejects cross-site browser requests: this API can write to local repos and has no login. */
export function originGuard(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    const origin = req.get("origin");
    if (origin !== undefined && !allowed.has(origin)) {
      res.status(403).json({ error: `origin not allowed: ${origin}` });
      return;
    }
    // HTML forms can only send form/text bodies cross-site without a CORS preflight; accept JSON only.
    if (req.method === "POST" && req.get("content-type") !== undefined && !req.is("application/json")) {
      res.status(415).json({ error: "request body must be JSON" });
      return;
    }
    next();
  };
}

export const apiErrorHandler: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: "invalid request", issues: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
  } else if (err instanceof InvalidRunIdError) {
    res.status(400).json({ error: err.message });
  } else if (err instanceof RunNotFoundError) {
    res.status(404).json({ error: err.message });
  } else if (err instanceof IllegalTransitionError) {
    res.status(409).json({ error: err.message });
  } else if (err instanceof PublishError) {
    res.status(409).json({ error: err.message });
  } else if (err instanceof GitError) {
    // Usually a push problem (no access, no network, rejected). git's own message helps the developer most.
    res.status(502).json({ error: `git ${err.args.at(0) ?? ""} failed: ${err.stderr.trim().slice(0, 500) || "no details"}` });
  } else if (err instanceof WorkspaceError || err instanceof WorkspaceViolationError) {
    res.status(400).json({ error: err.message });
  } else if (err instanceof CorruptRunError) {
    res.status(500).json({ error: err.message });
  } else {
    console.error(err);
    res.status(500).json({ error: err instanceof Error ? err.message : "internal error" });
  }
};
