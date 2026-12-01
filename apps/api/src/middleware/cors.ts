import type { NextFunction, Request, Response } from "express";

/** Live Vercel app that calls this API. Always allowed, even if CORS_ORIGIN is unset. */
export const PRODUCTION_WEB_ORIGIN = "https://prep-kit-rho.vercel.app";

const LOCAL_DEV_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];

/**
 * Browser origins allowed to call the API.
 * `CORS_ORIGIN` is a comma-separated extra list (preview URLs, custom domains).
 */
export function allowedCorsOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = (env.CORS_ORIGIN ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  return [...new Set([PRODUCTION_WEB_ORIGIN, ...LOCAL_DEV_ORIGINS, ...configured])];
}

export function createCorsMiddleware(env: NodeJS.ProcessEnv = process.env) {
  const allowed = new Set(allowedCorsOrigins(env));
  return function corsMiddleware(req: Request, res: Response, next: NextFunction): void {
    const origin = req.header("Origin");
    if (origin && allowed.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader(
        "Access-Control-Allow-Methods",
        "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
      );
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  };
}
