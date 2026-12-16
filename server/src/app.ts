import express, { type Express } from "express";

/**
 * Builds the Express app without starting a listener, so tests can mount it on a random port.
 * Routes for runs (POST /api/runs, approve/reject) are added in M3.
 */
export function createApp(): Express {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  return app;
}
