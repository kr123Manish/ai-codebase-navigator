import { existsSync } from "node:fs";
import path from "node:path";
import express, { type Express } from "express";
import { apiErrorHandler, createApiRouter, originGuard, type ApiDeps } from "./api/routes.js";

export interface AppOptions {
  api?: ApiDeps;
  allowedOrigins?: readonly string[];
  /** Built web UI to serve at "/", if it exists. */
  webDistDir?: string;
}

/**
 * Builds the Express app without starting a listener, so tests can mount it on a random port.
 */
export function createApp(options: AppOptions = {}): Express {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  if (options.api) {
    app.use("/api", originGuard(options.allowedOrigins ?? []), createApiRouter(options.api));
  }
  app.use("/api", apiErrorHandler);

  if (options.webDistDir && existsSync(path.join(options.webDistDir, "index.html"))) {
    const dist = options.webDistDir;
    app.use(express.static(dist));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
  }

  return app;
}
