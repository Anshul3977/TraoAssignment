import type { Server } from "node:http";
import type { Express } from "express";
import mongoose from "mongoose";
import { createApp } from "./app.js";
import { createMongooseUserStore } from "./auth/mongooseStore.js";
import { attachMongoErrorLogger, connectMongo, isMongoReady } from "./db/connect.js";
import { listQueuedJobIds, markInterruptedRunningJobs } from "./jobs/store.js";

const DEFAULT_PORT = 4000;
const DEFAULT_RETRY_MS = 15_000;

export type ConnectFn = (uri: string) => Promise<unknown>;

export type StartServerOptions = {
  /** Full environment. Defaults to `process.env` when omitted. */
  env?: NodeJS.ProcessEnv;
  /** Override `PORT` (use `0` in tests for an ephemeral port). */
  port?: number;
  connect?: ConnectFn;
  retryMs?: number;
  /** When false, data routes return 503. Defaults to the live Mongo ready state. */
  dbReady?: () => boolean;
};

export function readPort(env: NodeJS.ProcessEnv, override?: number): number {
  if (override !== undefined) {
    if (!Number.isInteger(override) || override < 0 || override > 65535) {
      throw new Error(`Invalid port: ${override}`);
    }
    return override;
  }
  const raw = env.PORT;
  if (raw === undefined || raw.trim() === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${raw}`);
  }
  return port;
}

function errorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "mongodb://<redacted>");
}

function listen(app: Express, port: number, host: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve(server);
    };
    server.once("error", onError);
    server.once("listening", onListening);
  });
}

/**
 * Bind `0.0.0.0:$PORT` before any external I/O. MongoDB failures are logged
 * and retried; they must not take the process down or delay `GET /health`.
 */
export async function startServer(options: StartServerOptions = {}): Promise<Server> {
  const env = options.env ?? process.env;
  if (!env.JWT_SECRET?.trim()) {
    console.error("JWT_SECRET is required. Auth routes will fail until it is set.");
  }

  attachMongoErrorLogger();
  mongoose.set("bufferCommands", false);

  const { app, worker } = createApp({
    userStore: createMongooseUserStore(),
    allowPrivateHosts: env.ALLOW_PRIVATE_HOSTS === "true",
    dbReady: options.dbReady ?? isMongoReady,
    env,
  });

  const port = readPort(env, options.port);
  const server = await listen(app, port, "0.0.0.0");
  // Category regen is a synchronous LLM POST; Render/Node defaults can cut it off.
  server.setTimeout(3 * 60 * 1000);
  console.log(`API listening on http://0.0.0.0:${port}`);

  let closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  server.on("close", () => {
    closed = true;
    if (retry) clearTimeout(retry);
  });

  const connect = options.connect ?? ((uri: string) => connectMongo(uri));
  const retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
  let resumed = false;

  const connectInBackground = async (): Promise<void> => {
    if (closed) return;
    const uri = env.MONGODB_URI?.trim() ?? "";
    if (!uri) {
      console.error("MONGODB_URI is required. Persistence stays unavailable until it is set.");
      return;
    }
    try {
      await connect(uri);
      if (closed || resumed) return;
      const interrupted = await markInterruptedRunningJobs();
      if (interrupted > 0) {
        console.warn(
          `Marked ${interrupted} in-flight job(s) as failed (INTERRUPTED). Clients may retry.`,
        );
      }
      for (const id of await listQueuedJobIds()) {
        worker.enqueue(id);
      }
      resumed = true;
      console.log("MongoDB connected");
    } catch (err) {
      if (closed) return;
      console.error(
        `MongoDB connection failed (${errorMessage(err)}). /health stays up; retrying in ${retryMs}ms.`,
      );
      retry = setTimeout(() => {
        void connectInBackground();
      }, retryMs);
      retry.unref();
    }
  };

  void connectInBackground();
  return server;
}
