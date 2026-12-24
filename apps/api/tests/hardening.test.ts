import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { io as createClient, type Socket as ClientSocket } from "socket.io-client";
import request from "supertest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import {
  connectMongo,
  disconnectMongo,
  getMongoReadiness,
} from "../src/database/mongo.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { ChatMessageModel } from "../src/models/chatMessage.model.js";
import { MeetingModel } from "../src/models/meeting.model.js";
import { ParticipantModel } from "../src/models/participant.model.js";
import { ChatService } from "../src/modules/chat/chat.service.js";
import { MeetingService } from "../src/modules/meetings/meeting.service.js";
import type { SocketAckResponse } from "../src/realtime/signaling.schemas.js";
import { createRealtimeGateway } from "../src/realtime/socketServer.js";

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

function toIsolatedHardeningMongoUri(baseUri: string): string {
  const parsed = new URL(baseUri);
  parsed.pathname = "/one_to_one_video_hardening_test";
  return parsed.toString();
}

function extractInviteToken(inviteUrl: string): string {
  const token = new URL(inviteUrl).searchParams.get("token");
  assert.ok(token);
  return token;
}

function connectSocket(port: number, token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = createClient(`http://127.0.0.1:${port}`, {
      transports: ["websocket"],
      reconnection: false,
      timeout: 3000,
      auth: { token },
    });
    client.once("connect", () => resolve(client));
    client.once("connect_error", (err) => {
      client.close();
      reject(err);
    });
  });
}

function emitWithAck<T = unknown>(
  socket: ClientSocket,
  event: string,
  payload?: unknown,
): Promise<SocketAckResponse<T>> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (res: SocketAckResponse<T>) => resolve(res));
  });
}

describe("Phase 6 hardening, failure matrix & security", () => {
  let baseUrl: string;
  let port: number;
  let httpServer: http.Server;
  let closeRealtime: () => Promise<void>;
  let testEnv: ReturnType<typeof parseEnv>;

  before(async () => {
    loadDotEnvIfPresent();
    const baseMongoUri = process.env.MONGODB_URI;
    assert.ok(baseMongoUri, "MONGODB_URI must be set for Phase 6 tests");

    testEnv = parseEnv({
      NODE_ENV: "test",
      PORT: "4000",
      WEB_ORIGIN: "https://meetu.example.com",
      PUBLIC_API_URL: "https://api.meetu.example.com",
      MONGODB_URI: toIsolatedHardeningMongoUri(baseMongoUri),
      SESSION_SIGNING_SECRET: "phase6-test-signing-secret-0123456789abcdef",
      TOKEN_HASH_PEPPER: "phase6-test-token-pepper-0123456789abcdef",
    });

    await connectMongo(testEnv.mongodbUri);
    await MeetingModel.syncIndexes();
    await ParticipantModel.syncIndexes();
    await ChatMessageModel.syncIndexes();

    const meetingService = new MeetingService(testEnv);
    const chatService = new ChatService(testEnv.chatMaxLength);
    const app = createApp({
      env: testEnv,
      getReadiness: getMongoReadiness,
      meetingService,
      chatService,
    });
    httpServer = http.createServer(app);
    const gateway = createRealtimeGateway(httpServer, {
      allowedOrigins: testEnv.webOrigins,
      sessionSigningSecret: testEnv.sessionSigningSecret,
      reconnectGraceSeconds: testEnv.reconnectGraceSeconds,
      chatService,
    });
    meetingService.setRealtimePublisher(gateway.publisher);
    chatService.setRealtimePublisher(gateway.publisher);
    closeRealtime = () => gateway.publisher.close();

    await new Promise<void>((resolve) => httpServer.listen(0, resolve));
    port = (httpServer.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  beforeEach(async () => {
    await ChatMessageModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await MeetingModel.deleteMany({});
  });

  after(async () => {
    await closeRealtime();
    await ChatMessageModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await MeetingModel.deleteMany({});
    await disconnectMongo();
  });

  it("sets strict security headers including no-referrer", async () => {
    const res = await request(baseUrl).get("/api/v1/health").expect(200);
    assert.equal(res.headers["referrer-policy"], "no-referrer");
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["x-frame-options"], "SAMEORIGIN");
    assert.equal(res.headers["x-powered-by"], undefined);
  });

  it("maps MongoDB connectivity errors to 503 DATABASE_UNAVAILABLE safely", () => {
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
      requestId: "req_db_outage_1",
      method: "POST",
      path: "/api/v1/meetings",
    };

    const mongoErr = new Error("connect ECONNREFUSED mongodb://secret:pw@host");
    mongoErr.name = "MongoNetworkError";

    errorHandler(
      mongoErr,
      mockReq as never,
      mockRes as never,
      (() => {}) as never,
    );

    assert.equal(statusCode, 503);
    assert.deepEqual(payload, {
      error: {
        code: "DATABASE_UNAVAILABLE",
        message: "Database is temporarily unavailable. Please try again.",
      },
      requestId: "req_db_outage_1",
    });
    assert.ok(!JSON.stringify(payload).includes("secret:pw"));
  });

  it("enforces REST rate limits on create, join, and chat writes", async () => {
    const meetingService = new MeetingService(testEnv);
    const chatService = new ChatService(testEnv.chatMaxLength);
    const limitedApp = createApp({
      env: testEnv,
      getReadiness: getMongoReadiness,
      meetingService,
      chatService,
      rateLimits: {
        createMaxPerMin: 2,
        joinMaxPerMin: 2,
        messageMaxPer10s: 2,
      },
    });

    const c1 = await request(limitedApp).post("/api/v1/meetings").send({}).expect(201);
    await request(limitedApp).post("/api/v1/meetings").send({}).expect(201);
    const c3 = await request(limitedApp).post("/api/v1/meetings").send({}).expect(429);
    assert.equal(c3.body.error.code, "RATE_LIMITED");
    assert.ok(c3.headers["retry-after"]);

    const { roomId } = c1.body.data.meeting;
    const { hostToken } = c1.body.data;
    await request(limitedApp)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "host", hostToken })
      .expect(200);
    const j2 = await request(limitedApp)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "host", hostToken })
      .expect(200);
    const j3 = await request(limitedApp)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "host", hostToken })
      .expect(429);
    assert.equal(j3.body.error.code, "RATE_LIMITED");

    const hostSession = j2.body.data.participantSessionToken;
    await request(limitedApp)
      .post(`/api/v1/meetings/${roomId}/messages`)
      .set("Authorization", `Bearer ${hostSession}`)
      .send({ messageId: "msg_rl_0001", text: "One" })
      .expect(201);
    await request(limitedApp)
      .post(`/api/v1/meetings/${roomId}/messages`)
      .set("Authorization", `Bearer ${hostSession}`)
      .send({ messageId: "msg_rl_0002", text: "Two" })
      .expect(201);
    const m3 = await request(limitedApp)
      .post(`/api/v1/meetings/${roomId}/messages`)
      .set("Authorization", `Bearer ${hostSession}`)
      .send({ messageId: "msg_rl_0003", text: "Three" })
      .expect(429);
    assert.equal(m3.body.error.code, "RATE_LIMITED");
  });

  it("auto-expires empty WAITING rooms and blocks reconnect if host ended while guest disconnected", async () => {
    const emptyRoom = await request(baseUrl)
      .post("/api/v1/meetings")
      .send({ title: "Idle waiting room" })
      .expect(201);
    const idleRoomId: string = emptyRoom.body.data.meeting.roomId;
    const idleInvite = extractInviteToken(emptyRoom.body.data.inviteUrl);

    await MeetingModel.updateOne(
      { roomId: idleRoomId },
      { $set: { inviteExpiresAt: new Date(Date.now() - 2000) } },
    );

    const meta = await request(baseUrl)
      .get(`/api/v1/meetings/${idleRoomId}`)
      .expect(200);
    assert.equal(meta.body.data.meeting.status, "EXPIRED");

    const joinExpired = await request(baseUrl)
      .post(`/api/v1/meetings/${idleRoomId}/join`)
      .send({ mode: "guest", inviteToken: idleInvite, displayName: "Bob" })
      .expect(410);
    assert.equal(joinExpired.body.error.code, "MEETING_EXPIRED");

    // Host ends meeting while guest is disconnected -> guest reconnect must fail cleanly.
    const activeCreate = await request(baseUrl)
      .post("/api/v1/meetings")
      .send({ title: "Disconnect then end" })
      .expect(201);
    const roomId: string = activeCreate.body.data.meeting.roomId;
    const hostJoin = await request(baseUrl)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "host", hostToken: activeCreate.body.data.hostToken })
      .expect(200);
    const guestJoin = await request(baseUrl)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({
        mode: "guest",
        inviteToken: extractInviteToken(activeCreate.body.data.inviteUrl),
        displayName: "Bob",
      })
      .expect(200);

    const guestSock = await connectSocket(port, guestJoin.body.data.socketToken);
    await emitWithAck(guestSock, "room:join", { roomId });
    guestSock.close();

    await request(baseUrl)
      .post(`/api/v1/meetings/${roomId}/end`)
      .set("Authorization", `Bearer ${hostJoin.body.data.participantSessionToken}`)
      .expect(200);

    const restReconnect = await request(baseUrl)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({
        mode: "reconnect",
        participantSessionToken: guestJoin.body.data.participantSessionToken,
      })
      .expect(410);
    assert.equal(restReconnect.body.error.code, "MEETING_ENDED");

    await assert.rejects(
      () => connectSocket(port, guestJoin.body.data.socketToken),
      /MEETING_UNAVAILABLE/,
    );
  });

  it("enforces live Socket.IO rate limits over WebSocket", async () => {
    const createRes = await request(baseUrl)
      .post("/api/v1/meetings")
      .send({ title: "Socket rate limit room" })
      .expect(201);
    const roomId: string = createRes.body.data.meeting.roomId;
    const hostJoin = await request(baseUrl)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "host", hostToken: createRes.body.data.hostToken })
      .expect(200);

    const sock = await connectSocket(port, hostJoin.body.data.socketToken);
    try {
      let rateLimited = false;
      for (let i = 0; i < 12; i++) {
        const ack = await emitWithAck(sock, "room:join", { roomId });
        if (!ack.ok && ack.error.code === "RATE_LIMITED") {
          rateLimited = true;
          break;
        }
      }
      assert.equal(rateLimited, true);
    } finally {
      sock.close();
    }
  });
});
