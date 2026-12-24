import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { io as createClient } from "socket.io-client";
import request from "supertest";
import { createApp } from "../src/app.js";
import { EnvValidationError, parseEnv } from "../src/config/env.js";
import { connectMongo, getMongoReadiness } from "../src/database/mongo.js";
import { AppError, errorHandler } from "../src/middleware/errorHandler.js";
import { createSocketServer } from "../src/realtime/socketServer.js";

const validEnv = {
  NODE_ENV: "test",
  PORT: "4000",
  WEB_ORIGIN: "http://localhost:3000",
  PUBLIC_API_URL: "http://localhost:4000",
  MONGODB_URI:
    "mongodb://user:pass@127.0.0.1:27017/one_to_one_video?authSource=admin",
  SESSION_SIGNING_SECRET: "test-signing-secret-1234567890abcdef",
  TOKEN_HASH_PEPPER: "test-hash-pepper-1234567890abcdef",
};

describe("Phase 1 foundation", () => {
  describe("environment validation", () => {
    it("parses valid configuration with safe defaults", () => {
      const env = parseEnv(validEnv);
      assert.equal(env.port, 4000);
      assert.deepEqual(env.webOrigins, ["http://localhost:3000"]);
      assert.equal(env.roomMaxParticipants, 2);
      assert.deepEqual(env.stunUrls, []);
    });

    it("rejects invalid MONGODB_URI without leaking secret values", () => {
      const secret = "super-secret-password-value-999";
      assert.throws(
        () =>
          parseEnv({
            ...validEnv,
            MONGODB_URI: `https://user:${secret}@example.com/db`,
            SESSION_SIGNING_SECRET: secret,
          }),
        (err: unknown) => {
          assert.ok(err instanceof EnvValidationError);
          assert.match(err.message, /MONGODB_URI/);
          assert.ok(!err.message.includes(secret));
          return true;
        },
      );
    });

    it("rejects wildcard CORS origin and placeholder secrets in production", () => {
      assert.throws(
        () => parseEnv({ ...validEnv, WEB_ORIGIN: "*" }),
        EnvValidationError,
      );

      assert.throws(
        () =>
          parseEnv({
            ...validEnv,
            NODE_ENV: "production",
            SESSION_SIGNING_SECRET:
              "replace-with-long-random-secret-at-least-32-chars",
          }),
        EnvValidationError,
      );
    });
  });

  describe("HTTP app, health, readiness, CORS, and errors", () => {
    it("GET /api/v1/health returns ok with requestId and no secret leakage", async () => {
      const app = createApp({
        env: { webOrigins: ["http://localhost:3000"] },
        getReadiness: () => ({ ready: true, state: "connected" }),
      });

      const res = await request(app).get("/api/v1/health").expect(200);
      assert.deepEqual(res.body.data, { status: "ok" });
      assert.match(res.body.requestId, /^req_/);
      assert.equal(res.headers["x-request-id"], res.body.requestId);
      assert.equal(res.headers["x-powered-by"], undefined);
      assert.ok(!JSON.stringify(res.body).includes("mongodb"));
    });

    it("echoes valid X-Request-Id and replaces malformed values", async () => {
      const app = createApp({
        env: { webOrigins: ["http://localhost:3000"] },
        getReadiness: () => ({ ready: true, state: "connected" }),
      });

      const validId = "req_custom-id-1234";
      const ok = await request(app)
        .get("/api/v1/health")
        .set("X-Request-Id", validId)
        .expect(200);
      assert.equal(ok.body.requestId, validId);

      const bad = await request(app)
        .get("/api/v1/health")
        .set("X-Request-Id", "bad value with spaces!")
        .expect(200);
      assert.notEqual(bad.body.requestId, "bad value with spaces!");
      assert.match(bad.body.requestId, /^req_/);
    });

    it("GET /api/v1/ready reflects database readiness", async () => {
      const readyApp = createApp({
        env: { webOrigins: ["http://localhost:3000"] },
        getReadiness: () => ({ ready: true, state: "connected" }),
      });
      await request(readyApp).get("/api/v1/ready").expect(200);

      const downApp = createApp({
        env: { webOrigins: ["http://localhost:3000"] },
        getReadiness: () => ({ ready: false, state: "disconnected" }),
      });
      const res = await request(downApp).get("/api/v1/ready").expect(503);
      assert.equal(res.body.error.code, "DATABASE_UNAVAILABLE");
    });

    it("enforces exact CORS origin allowlist", async () => {
      const app = createApp({
        env: { webOrigins: ["https://meetu.example.com"] },
        getReadiness: () => ({ ready: true, state: "connected" }),
      });

      const allowed = await request(app)
        .get("/api/v1/health")
        .set("Origin", "https://meetu.example.com")
        .expect(200);
      assert.equal(
        allowed.headers["access-control-allow-origin"],
        "https://meetu.example.com",
      );

      const disallowed = await request(app)
        .get("/api/v1/health")
        .set("Origin", "https://evil.example.com")
        .expect(200);
      assert.equal(disallowed.headers["access-control-allow-origin"], undefined);
    });

    it("returns structured 404 and masks internal error details", async () => {
      const app = createApp({
        env: { webOrigins: ["http://localhost:3000"] },
        getReadiness: () => ({ ready: true, state: "connected" }),
      });
      const missing = await request(app).get("/api/v1/does-not-exist").expect(404);
      assert.equal(missing.body.error.code, "NOT_FOUND");
      assert.ok(missing.body.requestId);

      let statusCode = 0;
      let payload: unknown;
      const mockRes = {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(body: unknown) {
          payload = body;
          return this;
        },
      };
      const mockReq = {
        requestId: "req_test-1234",
        method: "GET",
        path: "/boom",
      };

      errorHandler(
        new AppError(403, "FORBIDDEN", "Not allowed."),
        mockReq as never,
        mockRes as never,
        (() => {}) as never,
      );
      assert.equal(statusCode, 403);
      assert.deepEqual(payload, {
        error: { code: "FORBIDDEN", message: "Not allowed." },
        requestId: "req_test-1234",
      });

      errorHandler(
        new Error("secret internal stack details"),
        mockReq as never,
        mockRes as never,
        (() => {}) as never,
      );
      assert.equal(statusCode, 500);
      assert.ok(!JSON.stringify(payload).includes("secret internal stack"));
      assert.deepEqual(payload, {
        error: {
          code: "INTERNAL_ERROR",
          message: "An unexpected error occurred.",
        },
        requestId: "req_test-1234",
      });
    });
  });

  describe("MongoDB safe failure handling", () => {
    it("fails safely with invalid URI without leaking credentials", async () => {
      const secretPass = "do-not-leak-mongo-pass";
      await assert.rejects(
        () =>
          connectMongo(
            `mongodb://baduser:${secretPass}@127.0.0.1:1/test_db?authSource=admin`,
            300,
          ),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /MongoDB connection failed/);
          assert.ok(!err.message.includes(secretPass));
          assert.equal(getMongoReadiness().ready, false);
          return true;
        },
      );
    });
  });

  describe("Socket.IO fail-closed Phase 1 guard", () => {
    it("rejects unauthenticated socket connections", async () => {
      const app = createApp({
        env: { webOrigins: ["http://localhost:3000"] },
        getReadiness: () => ({ ready: true, state: "connected" }),
      });
      const server = http.createServer(app);
      const io = createSocketServer(server, {
        allowedOrigins: ["http://localhost:3000"],
      });

      await new Promise<void>((resolve) => server.listen(0, resolve));
      const { port } = server.address() as AddressInfo;

      const client = createClient(`http://127.0.0.1:${port}`, {
        transports: ["websocket"],
        reconnection: false,
        timeout: 2000,
      });

      const error = await new Promise<Error>((resolve, reject) => {
        client.once("connect", () =>
          reject(new Error("Should not have connected without auth")),
        );
        client.once("connect_error", (err) => resolve(err));
      });

      assert.equal(error.message, "UNAUTHORIZED");
      client.close();
      await new Promise<void>((resolve) => io.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
  });
});
