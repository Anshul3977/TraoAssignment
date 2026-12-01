import cookieParser from "cookie-parser";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { createAuthRouter } from "./auth/routes.js";
import { createMemoryUserStore, type UserStore } from "./auth/store.js";
import { sendError } from "./errors.js";
import { createJobsRouter } from "./jobs/routes.js";
import {
  JobWorker,
  type JobWorkerOptions,
  type PipelineRunner,
} from "./jobs/worker.js";
import { createKitsRouter } from "./kits/routes.js";
import type { RegenerateDeps } from "./kits/regenerate.js";
import { attachSession } from "./middleware/auth.js";
import { createCorsMiddleware } from "./middleware/cors.js";
import { createHealthRouter } from "./routes/health.js";

export type CreateAppOptions = {
  userStore?: UserStore;
  /** Disable rate limiting in tests. */
  disableRateLimit?: boolean;
  /** Injected pipeline (tests). Defaults to `@prep/core` `runPipeline`. */
  runPipeline?: PipelineRunner;
  allowPrivateHosts?: boolean;
  workerConcurrency?: number;
  /** Injected regenerate helpers (tests). */
  regenerateDeps?: RegenerateDeps;
  /**
   * When provided, every route except `GET /health` returns 503 until this
   * reports the database is usable. Health stays up either way.
   */
  dbReady?: () => boolean;
  /** Environment used for CORS. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
};

export function createApp(options: CreateAppOptions = {}): {
  app: Express;
  userStore: UserStore;
  worker: JobWorker;
} {
  const userStore = options.userStore ?? createMemoryUserStore();
  const workerOpts: JobWorkerOptions = {
    runPipeline: options.runPipeline,
    allowPrivateHosts: options.allowPrivateHosts,
    concurrency: options.workerConcurrency,
  };
  const worker = new JobWorker(workerOpts);
  const app = express();

  app.disable("x-powered-by");
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
    }),
  );
  app.use(createCorsMiddleware(options.env));
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  if (!options.disableRateLimit) {
    app.use(
      rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 300,
        standardHeaders: true,
        legacyHeaders: false,
        skip: (req) => req.path === "/health" || req.method === "OPTIONS",
        handler: (_req, res) => {
          sendError(res, 429, "RATE_LIMITED", "Too many requests. Try again later.");
        },
      }),
    );
  }

  app.use(createHealthRouter());

  if (options.dbReady) {
    const dbReady = options.dbReady;
    app.use((req, res, next) => {
      if (req.path === "/health") {
        next();
        return;
      }
      if (!dbReady()) {
        sendError(res, 503, "UNAVAILABLE", "Database is not connected.");
        return;
      }
      next();
    });
  }

  app.use(attachSession(userStore));
  app.use("/auth", createAuthRouter(userStore));
  app.use("/kits", createKitsRouter(worker, options.regenerateDeps));
  app.use("/jobs", createJobsRouter(worker));

  app.use((_req, res) => {
    sendError(res, 404, "NOT_FOUND", "Route not found.");
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    if (res.headersSent) return;
    sendError(res, 500, "INTERNAL_ERROR", "An unexpected error occurred.");
  });

  return { app, userStore, worker };
}
