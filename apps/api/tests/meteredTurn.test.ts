import assert from "node:assert/strict";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { Express } from "express";
import request from "supertest";
import { createApp } from "../src/app.js";
import { EnvValidationError, parseEnv } from "../src/config/env.js";
import {
  connectMongo,
  disconnectMongo,
  getMongoReadiness,
} from "../src/database/mongo.js";
import { MeetingModel } from "../src/models/meeting.model.js";
import { ParticipantModel } from "../src/models/participant.model.js";
import { TurnCredentialModel } from "../src/models/turnCredential.model.js";
import { MeetingService } from "../src/modules/meetings/meeting.service.js";
import { MeteredTurnService } from "../src/modules/turn/meteredTurn.service.js";

function loadDotEnvIfPresent(): void {
  if (process.env.MONGODB_URI) {
    return;
  }
  try {
    process.loadEnvFile(path.resolve(process.cwd(), "../../.env"));
  } catch {
    // Allow running when env vars are injected directly.
  }
}

function toIsolatedTestMongoUri(baseUri: string): string {
  const parsed = new URL(baseUri);
  parsed.pathname = "/one_to_one_video_test_metered";
  return parsed.toString();
}

describe("Metered TURN credential lifecycle, ICE delivery, and usage monitoring", () => {
  let baseMongoUri: string;

  before(async () => {
    loadDotEnvIfPresent();
    assert.ok(
      process.env.MONGODB_URI,
      "MONGODB_URI must be configured to run Metered TURN integration tests",
    );
    baseMongoUri = toIsolatedTestMongoUri(process.env.MONGODB_URI);
    await connectMongo(baseMongoUri);
    await TurnCredentialModel.syncIndexes();
    await MeetingModel.syncIndexes();
    await ParticipantModel.syncIndexes();
  });

  beforeEach(async () => {
    await TurnCredentialModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await MeetingModel.deleteMany({});
  });

  after(async () => {
    await TurnCredentialModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await MeetingModel.deleteMany({});
    await disconnectMongo();
  });

  it("validates Metered env vars without leaking secrets in errors", () => {
    const base = {
      NODE_ENV: "production",
      PORT: "4000",
      WEB_ORIGIN: "https://meetu-web.example.workers.dev",
      PUBLIC_API_URL: "https://meetu-api.example.com",
      MONGODB_URI: "mongodb+srv://user:pass@cluster.example.net/db",
      SESSION_SIGNING_SECRET: "a-very-long-signing-secret-at-least-32-chars",
      TOKEN_HASH_PEPPER: "a-very-long-token-pepper-at-least-32-chars",
      METERED_APP_NAME: "meetu",
      METERED_SECRET_KEY: "super-secret-metered-key-do-not-leak",
    };

    const parsed = parseEnv(base);
    assert.equal(parsed.meteredAppName, "meetu");
    assert.equal(parsed.meteredTurnTtlSeconds, 86400);
    assert.equal(parsed.meteredTurnRotateSeconds, 43200);

    assert.throws(
      () => parseEnv({ ...base, METERED_APP_NAME: "" }),
      (err: unknown) => {
        assert.ok(err instanceof EnvValidationError);
        assert.ok(!err.message.includes("super-secret-metered-key-do-not-leak"));
        return true;
      },
    );

    assert.throws(
      () =>
        parseEnv({
          ...base,
          METERED_TURN_TTL_SECONDS: "86400",
          METERED_TURN_ROTATE_SECONDS: "50000",
        }),
      EnvValidationError,
    );
  });

  it("creates 24h credentials, enforces single-flight creation, respects 2-min propagation on 12h rotation, and falls back safely", async () => {
    const testEnv = parseEnv({
      NODE_ENV: "test",
      PORT: "4000",
      WEB_ORIGIN: "https://meetu-web.example.workers.dev",
      PUBLIC_API_URL: "https://meetu-api.example.com",
      MONGODB_URI: baseMongoUri,
      SESSION_SIGNING_SECRET: "metered-test-signing-secret-0123456789abcdef",
      TOKEN_HASH_PEPPER: "metered-test-token-pepper-0123456789abcdef",
      STUN_URLS: "stun:stun.fallback.example.com:3478",
      METERED_APP_NAME: "meetu",
      METERED_SECRET_KEY: "metered-secret-only-server",
      METERED_TURN_TTL_SECONDS: "86400",
      METERED_TURN_ROTATE_SECONDS: "43200",
      METERED_TURN_LABEL: "meetu-test",
    });

    let nowMs = Date.UTC(2026, 11, 25, 0, 0, 0);
    let createCalls = 0;
    let getCredCalls = 0;
    let forceFailGet = false;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const parsed = new URL(url);
      assert.equal(parsed.hostname, "meetu.metered.live");

      if (parsed.pathname === "/api/v1/turn/credential" && init?.method === "POST") {
        assert.equal(parsed.searchParams.get("secretKey"), "metered-secret-only-server");
        const reqBody = JSON.parse(String(init.body)) as {
          expiryInSeconds: number;
          label: string;
        };
        assert.equal(reqBody.expiryInSeconds, 86400);
        assert.equal(reqBody.label, "meetu-test");
        createCalls += 1;
        return new Response(
          JSON.stringify({
            username: `u_cred_${createCalls}`,
            password: `pw_cred_${createCalls}`,
            apiKey: `api_cred_${createCalls}`,
            expiryInSeconds: 86400,
            label: "meetu-test",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (parsed.pathname === "/api/v1/turn/credentials") {
        if (forceFailGet) {
          return new Response("upstream error", { status: 502 });
        }
        getCredCalls += 1;
        const apiKey = parsed.searchParams.get("apiKey");
        const slot = apiKey === "api_cred_2" ? "2" : "1";
        return new Response(
          JSON.stringify([
            { urls: "stun:stun.relay.metered.ca:80" },
            {
              urls: "turns:global.relay.metered.ca:443?transport=tcp",
              username: `u_cred_${slot}`,
              credential: `pw_cred_${slot}`,
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const service = new MeteredTurnService(
      testEnv,
      mockFetch,
      () => new Date(nowMs),
    );

    // Concurrent initial calls should mint only one 24h credential.
    const [batchA, batchB] = await Promise.all([
      service.getIceServers(),
      service.getIceServers(),
    ]);
    assert.equal(createCalls, 1);
    assert.equal(getCredCalls, 1);
    assert.equal(batchA[1]?.username, "u_cred_1");
    assert.equal(batchB[1]?.username, "u_cred_1");

    const stored1 = await TurnCredentialModel.findOne({ username: "u_cred_1" });
    assert.ok(stored1);
    assert.equal(stored1.expiryInSeconds, 86400);
    assert.equal(
      stored1.expiresAt.getTime() - stored1.createdAt.getTime(),
      86400 * 1000,
    );

    // Advance past 12h rotation window (+12h 1m): creates cred_2, but within 2-min
    // propagation delay clients still receive already-propagated u_cred_1.
    nowMs += 43260 * 1000;
    const overlapServers = await service.getIceServers();
    assert.equal(createCalls, 2);
    assert.equal(overlapServers[1]?.username, "u_cred_1");

    // After 2-min propagation finishes (+3m), clients smoothly receive u_cred_2.
    nowMs += 180 * 1000;
    const rotatedServers = await service.getIceServers();
    assert.equal(createCalls, 2);
    assert.equal(rotatedServers[1]?.username, "u_cred_2");

    // When upstream fails with uncached credential, service falls back to static STUN.
    nowMs += 6 * 60_000;
    forceFailGet = true;
    const fallbackServers = await service.getIceServers();
    assert.deepEqual(fallbackServers, [
      { urls: ["stun:stun.fallback.example.com:3478"] },
    ]);
  });

  it("serves ICE servers on join/ice-servers and monitors per-credential usage securely", async () => {
    const testEnv = parseEnv({
      NODE_ENV: "test",
      PORT: "4000",
      WEB_ORIGIN: "https://meetu-web.example.workers.dev",
      PUBLIC_API_URL: "https://meetu-api.example.com",
      MONGODB_URI: baseMongoUri,
      SESSION_SIGNING_SECRET: "metered-http-signing-secret-0123456789abcdef",
      TOKEN_HASH_PEPPER: "metered-http-token-pepper-0123456789abcdef",
      STUN_URLS: "stun:stun.fallback.example.com:3478",
      METERED_APP_NAME: "meetu",
      METERED_SECRET_KEY: "secret-metered-key-value",
      TURN_MONITOR_TOKEN: "monitor-bearer-token-only",
    });

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const parsed = new URL(url);

      if (parsed.pathname === "/api/v1/turn/credential" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            username: "u_live_1",
            password: "pw_live_1",
            apiKey: "api_live_1",
            expiryInSeconds: 86400,
            label: "meetu-turn",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (parsed.pathname === "/api/v1/turn/credentials") {
        return new Response(
          JSON.stringify([
            { urls: "stun:stun.relay.metered.ca:80" },
            {
              urls: "turns:global.relay.metered.ca:443?transport=tcp",
              username: "u_live_1",
              credential: "pw_live_1",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (parsed.pathname === "/api/v1/turn/current_usage") {
        assert.equal(parsed.searchParams.get("secretKey"), "secret-metered-key-value");
        return new Response(
          JSON.stringify({ quotaInGB: 20, usageInGB: 1.75, overageInGB: 0 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (parsed.pathname === "/api/v1/turn/current_usage_for_user") {
        assert.equal(parsed.searchParams.get("secretKey"), "secret-metered-key-value");
        assert.equal(parsed.searchParams.get("username"), "u_live_1");
        return new Response(
          JSON.stringify({ usageInGB: 1.75 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const turnService = new MeteredTurnService(testEnv, mockFetch);
    const meetingService = new MeetingService(testEnv, undefined, turnService);
    const app: Express = createApp({
      env: testEnv,
      getReadiness: getMongoReadiness,
      meetingService,
      turnService,
    });

    const createRes = await request(app)
      .post("/api/v1/meetings")
      .send({ title: "Metered ICE Test", hostDisplayName: "Host" })
      .expect(201);
    const roomId = createRes.body.data.meeting.roomId as string;
    const hostToken = createRes.body.data.hostToken as string;

    const joinRes = await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "host", hostToken, displayName: "Host" })
      .expect(200);
    const sessionToken = joinRes.body.data.participantSessionToken as string;
    assert.equal(joinRes.body.data.iceServers[1].username, "u_live_1");
    assert.ok(!JSON.stringify(joinRes.body).includes("secret-metered-key-value"));

    // Unauthenticated ICE server refresh must be rejected.
    await request(app).get(`/api/v1/meetings/${roomId}/ice-servers`).expect(401);

    const refreshRes = await request(app)
      .get(`/api/v1/meetings/${roomId}/ice-servers`)
      .set("Authorization", `Bearer ${sessionToken}`)
      .expect(200);
    assert.equal(refreshRes.body.data.iceServers[1].username, "u_live_1");

    // Usage endpoint rejects unauthenticated or wrong Bearer tokens.
    await request(app).get("/api/v1/turn/usage").expect(401);
    await request(app)
      .get("/api/v1/turn/usage")
      .set("Authorization", "Bearer wrong-token")
      .expect(401);

    const usageRes = await request(app)
      .get("/api/v1/turn/usage")
      .set("Authorization", "Bearer monitor-bearer-token-only")
      .expect(200);

    const usageBody = usageRes.body.data;
    assert.equal(usageBody.appName, "meetu");
    assert.equal(usageBody.accountUsage.quotaInGB, 20);
    assert.equal(usageBody.accountUsage.usageInGB, 1.75);
    assert.equal(usageBody.credentials.length, 1);
    assert.equal(usageBody.credentials[0].username, "u_live_1");
    assert.equal(usageBody.credentials[0].usageInGB, 1.75);
    assert.equal(usageBody.credentials[0].upstreamFound, true);
    assert.ok(!JSON.stringify(usageBody).includes("secret-metered-key-value"));
    assert.ok(!JSON.stringify(usageBody).includes("api_live_1"));

    const persisted = await TurnCredentialModel.findOne({ username: "u_live_1" });
    assert.equal(persisted?.lastUsageInGB, 1.75);
  });
});
