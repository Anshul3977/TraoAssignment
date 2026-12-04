import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createApp } from "./app.js";
import { PRODUCTION_WEB_ORIGIN } from "./middleware/cors.js";
import { startServer } from "./server.js";

describe("GET /health", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve, reject) => {
            if (!server.listening) {
              resolve();
              return;
            }
            server.close((err) => (err ? reject(err) : resolve()));
          }),
      ),
    );
  });

  it("returns 200 JSON", async () => {
    const { app } = createApp({ disableRateLimit: true });
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toEqual({ ok: true });
  });

  it("stays 200 when the database is down and other routes return 503", async () => {
    const { app } = createApp({ disableRateLimit: true, dbReady: () => false });
    const health = await request(app).get("/health");
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ ok: true });

    const me = await request(app).get("/auth/me");
    expect(me.status).toBe(503);
    expect(me.body.error.code).toBe("UNAVAILABLE");
  });

  it("listens on 0.0.0.0 and answers /health while Mongo is still connecting", async () => {
    let connectStarted = false;
    const server = await startServer({
      port: 0,
      env: {
        JWT_SECRET: "test-jwt-secret",
        MONGODB_URI: "mongodb+srv://user:pass@m0.unbsyah.mongodb.net/prep-kit",
      },
      dbReady: () => false,
      connect: () => {
        connectStarted = true;
        return new Promise(() => {
          /* never resolves — simulates a slow SRV lookup */
        });
      },
    });
    servers.push(server);

    const address = server.address();
    expect(address).toMatchObject({ address: "0.0.0.0" });

    const started = Date.now();
    const res = await request(server).get("/health");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(connectStarted).toBe(true);

    const meStarted = Date.now();
    const me = await request(server).get("/auth/me");
    expect(Date.now() - meStarted).toBeLessThan(1000);
    expect(me.status).toBe(503);
  });

  it("keeps serving /health when Mongo connect rejects", async () => {
    const server = await startServer({
      port: 0,
      retryMs: 60_000,
      env: {
        JWT_SECRET: "test-jwt-secret",
        MONGODB_URI: "mongodb+srv://user:pass@m0.unbsyah.mongodb.net/prep-kit",
      },
      dbReady: () => false,
      connect: async () => {
        throw new Error("querySrv ENOTFOUND _mongodb._tcp.m0.unbsyah.mongodb.net");
      },
    });
    servers.push(server);

    const first = await request(server).get("/health");
    const second = await request(server).get("/health");
    expect(first.status).toBe(200);
    expect(second.body).toEqual({ ok: true });
  });
});

describe("CORS", () => {
  it("allows the Vercel app, local dev, and CORS_ORIGIN", async () => {
    const { app } = createApp({
      disableRateLimit: true,
      env: { CORS_ORIGIN: "https://preview.example, https://staging.example" },
    });

    for (const origin of [
      PRODUCTION_WEB_ORIGIN,
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "https://preview.example",
      "https://staging.example",
    ]) {
      const res = await request(app).get("/health").set("Origin", origin);
      expect(res.status).toBe(200);
      expect(res.headers["access-control-allow-origin"]).toBe(origin);
      expect(res.headers["access-control-allow-credentials"]).toBe("true");
      expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    }

    const preflight = await request(app)
      .options("/auth/login")
      .set("Origin", PRODUCTION_WEB_ORIGIN)
      .set("Access-Control-Request-Method", "POST");
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe(PRODUCTION_WEB_ORIGIN);
    expect(preflight.headers["access-control-allow-methods"]).toContain("POST");
  });

  it("does not reflect an unknown origin", async () => {
    const { app } = createApp({ disableRateLimit: true, env: {} });
    const res = await request(app).get("/health").set("Origin", "https://evil.example");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("omits CORS headers when the request has no Origin", async () => {
    const { app } = createApp({ disableRateLimit: true, env: {} });
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
