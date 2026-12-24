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

function toIsolatedChatMongoUri(baseUri: string): string {
  const parsed = new URL(baseUri);
  parsed.pathname = "/one_to_one_video_chat_test";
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

function waitForEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  timeoutMs = 3000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe("Phase 5 persistent chat & history", () => {
  let baseUrl: string;
  let port: number;
  let httpServer: http.Server;
  let closeRealtime: () => Promise<void>;

  before(async () => {
    loadDotEnvIfPresent();
    const baseMongoUri = process.env.MONGODB_URI;
    assert.ok(baseMongoUri, "MONGODB_URI must be set for Phase 5 tests");

    const testEnv = parseEnv({
      NODE_ENV: "test",
      PORT: "4000",
      WEB_ORIGIN: "https://meetu.example.com",
      PUBLIC_API_URL: "https://api.meetu.example.com",
      MONGODB_URI: toIsolatedChatMongoUri(baseMongoUri),
      SESSION_SIGNING_SECRET: "phase5-test-signing-secret-0123456789abcdef",
      TOKEN_HASH_PEPPER: "phase5-test-token-pepper-0123456789abcdef",
      CHAT_MAX_LENGTH: "500",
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

  async function createAndJoinPair(title: string) {
    const createRes = await request(baseUrl)
      .post("/api/v1/meetings")
      .send({ title, hostDisplayName: "Alice" })
      .expect(201);
    const roomId: string = createRes.body.data.meeting.roomId;
    const hostToken: string = createRes.body.data.hostToken;
    const inviteToken = extractInviteToken(createRes.body.data.inviteUrl);

    const hostJoin = await request(baseUrl)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "host", hostToken })
      .expect(200);
    const guestJoin = await request(baseUrl)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "guest", inviteToken, displayName: "Bob" })
      .expect(200);

    return {
      roomId,
      host: hostJoin.body.data as {
        participant: { participantId: string; displayName: string };
        participantSessionToken: string;
        socketToken: string;
      },
      guest: guestJoin.body.data as {
        participant: { participantId: string; displayName: string };
        participantSessionToken: string;
        socketToken: string;
      },
    };
  }

  it("persists chat messages once, broadcasts chat:new in real time, and supports socket chat:send", async () => {
    const room = await createAndJoinPair("Chat Realtime Room");
    const hostSock = await connectSocket(port, room.host.socketToken);
    const guestSock = await connectSocket(port, room.guest.socketToken);

    try {
      await emitWithAck(hostSock, "room:join", { roomId: room.roomId });
      await emitWithAck(guestSock, "room:join", { roomId: room.roomId });

      // Host sends via canonical POST /messages -> Guest receives chat:new.
      const guestReceivedP = waitForEvent<{
        message: {
          messageId: string;
          senderParticipantId: string;
          senderDisplayName: string;
          text: string;
        };
      }>(guestSock, "chat:new");

      const msgId1 = "msg_host_0001";
      const postRes = await request(baseUrl)
        .post(`/api/v1/meetings/${room.roomId}/messages`)
        .set("Authorization", `Bearer ${room.host.participantSessionToken}`)
        .send({
          messageId: msgId1,
          text: "Hello Bob!",
          senderParticipantId: "pt_spoofed", // must be ignored
          senderDisplayName: "SpoofedName", // must be ignored
        })
        .expect(201);

      assert.equal(postRes.body.data.message.messageId, msgId1);
      assert.equal(
        postRes.body.data.message.senderParticipantId,
        room.host.participant.participantId,
      );
      assert.equal(postRes.body.data.message.senderDisplayName, "Alice");

      const broadcastEvt = await guestReceivedP;
      assert.equal(broadcastEvt.message.messageId, msgId1);
      assert.equal(broadcastEvt.message.text, "Hello Bob!");

      // Duplicate retry with same messageId returns 200 without duplicating DB row or re-broadcasting.
      let duplicateBroadcast = false;
      guestSock.once("chat:new", () => {
        duplicateBroadcast = true;
      });
      const retryRes = await request(baseUrl)
        .post(`/api/v1/meetings/${room.roomId}/messages`)
        .set("Authorization", `Bearer ${room.host.participantSessionToken}`)
        .send({ messageId: msgId1, text: "Hello Bob!" })
        .expect(200);
      assert.equal(retryRes.body.data.message.messageId, msgId1);

      await new Promise((r) => setTimeout(r, 40));
      assert.equal(duplicateBroadcast, false);
      assert.equal(await ChatMessageModel.countDocuments({}), 1);

      // Guest replies via optional chat:send socket event -> Host receives chat:new.
      const hostReceivedP = waitForEvent<{
        message: { messageId: string; senderDisplayName: string; text: string };
      }>(hostSock, "chat:new");
      const ack = await emitWithAck(guestSock, "chat:send", {
        roomId: room.roomId,
        messageId: "msg_guest_0002",
        text: "Hi Alice!",
      });
      assert.equal(ack.ok, true);
      const replyEvt = await hostReceivedP;
      assert.equal(replyEvt.message.senderDisplayName, "Bob");
      assert.equal(replyEvt.message.text, "Hi Alice!");
      assert.equal(await ChatMessageModel.countDocuments({}), 2);
    } finally {
      hostSock.close();
      guestSock.close();
    }
  });

  it("paginates persisted history chronologically with cursor and enforces membership, validation, and ended-room rules", async () => {
    const roomA = await createAndJoinPair("Room A");
    const roomB = await createAndJoinPair("Room B");

    // Empty & oversized messages rejected.
    await request(baseUrl)
      .post(`/api/v1/meetings/${roomA.roomId}/messages`)
      .set("Authorization", `Bearer ${roomA.host.participantSessionToken}`)
      .send({ messageId: "msg_empty_0001", text: "   " })
      .expect(400);

    await request(baseUrl)
      .post(`/api/v1/meetings/${roomA.roomId}/messages`)
      .set("Authorization", `Bearer ${roomA.host.participantSessionToken}`)
      .send({ messageId: "msg_huge_0001", text: "x".repeat(501) })
      .expect(400);

    // Non-member (Room B) cannot read or write Room A chat.
    await request(baseUrl)
      .get(`/api/v1/meetings/${roomA.roomId}/messages`)
      .set("Authorization", `Bearer ${roomB.host.participantSessionToken}`)
      .expect(401);

    await request(baseUrl)
      .post(`/api/v1/meetings/${roomA.roomId}/messages`)
      .set("Authorization", `Bearer ${roomB.host.participantSessionToken}`)
      .send({ messageId: "msg_intruder_01", text: "Sneaking in" })
      .expect(401);

    // Send 5 messages sequentially to test cursor pagination cleanly.
    for (let i = 1; i <= 5; i++) {
      await request(baseUrl)
        .post(`/api/v1/meetings/${roomA.roomId}/messages`)
        .set("Authorization", `Bearer ${roomA.host.participantSessionToken}`)
        .send({ messageId: `msg_page_000${i}`, text: `Message ${i}` })
        .expect(201);
    }

    const page1 = await request(baseUrl)
      .get(`/api/v1/meetings/${roomA.roomId}/messages?limit=2`)
      .set("Authorization", `Bearer ${roomA.guest.participantSessionToken}`)
      .expect(200);
    assert.deepEqual(
      page1.body.data.messages.map((m: { text: string }) => m.text),
      ["Message 4", "Message 5"],
    );
    assert.ok(page1.body.data.nextCursor);

    const page2 = await request(baseUrl)
      .get(
        `/api/v1/meetings/${roomA.roomId}/messages?limit=2&before=${encodeURIComponent(page1.body.data.nextCursor)}`,
      )
      .set("Authorization", `Bearer ${roomA.guest.participantSessionToken}`)
      .expect(200);
    assert.deepEqual(
      page2.body.data.messages.map((m: { text: string }) => m.text),
      ["Message 2", "Message 3"],
    );
    assert.ok(page2.body.data.nextCursor);

    const page3 = await request(baseUrl)
      .get(
        `/api/v1/meetings/${roomA.roomId}/messages?limit=2&before=${encodeURIComponent(page2.body.data.nextCursor)}`,
      )
      .set("Authorization", `Bearer ${roomA.guest.participantSessionToken}`)
      .expect(200);
    assert.deepEqual(
      page3.body.data.messages.map((m: { text: string }) => m.text),
      ["Message 1"],
    );
    assert.equal(page3.body.data.nextCursor, null);

    // Guest who left cannot send messages.
    await request(baseUrl)
      .post(`/api/v1/meetings/${roomA.roomId}/leave`)
      .set("Authorization", `Bearer ${roomA.guest.participantSessionToken}`)
      .expect(200);
    await request(baseUrl)
      .post(`/api/v1/meetings/${roomA.roomId}/messages`)
      .set("Authorization", `Bearer ${roomA.guest.participantSessionToken}`)
      .send({ messageId: "msg_after_leave", text: "Should fail" })
      .expect(403);

    // Host ends meeting: sending fails (410), but history remains readable by host.
    await request(baseUrl)
      .post(`/api/v1/meetings/${roomA.roomId}/end`)
      .set("Authorization", `Bearer ${roomA.host.participantSessionToken}`)
      .expect(200);

    await request(baseUrl)
      .post(`/api/v1/meetings/${roomA.roomId}/messages`)
      .set("Authorization", `Bearer ${roomA.host.participantSessionToken}`)
      .send({ messageId: "msg_after_end01", text: "Should fail" })
      .expect(410);

    const postEndHistory = await request(baseUrl)
      .get(`/api/v1/meetings/${roomA.roomId}/messages`)
      .set("Authorization", `Bearer ${roomA.host.participantSessionToken}`)
      .expect(200);
    assert.equal(postEndHistory.body.data.messages.length, 5);
    assert.ok(!JSON.stringify(postEndHistory.body).includes("meetingId"));
  });

  it("does not broadcast chat:new when MongoDB persistence fails", async () => {
    const room = await createAndJoinPair("Persistence Guard Room");
    const meetingDoc = await MeetingModel.findOne({ roomId: room.roomId });
    const hostDoc = await ParticipantModel.findOne({
      participantId: room.host.participant.participantId,
    });
    assert.ok(meetingDoc && hostDoc);

    let broadcasted = false;
    const isolatedService = new ChatService(500, {
      async notifyParticipantLeft() {},
      async notifyMeetingEnded() {},
      async notifyChatMessage() {
        broadcasted = true;
      },
      async close() {},
    });

    const originalCreate = ChatMessageModel.create.bind(ChatMessageModel);
    ChatMessageModel.create = (() =>
      Promise.reject(new Error("Simulated DB outage"))) as never;
    try {
      await assert.rejects(
        () =>
          isolatedService.sendMessage(meetingDoc, hostDoc, {
            messageId: "msg_db_fail_01",
            text: "Must not broadcast",
          }),
        /Simulated DB outage/,
      );
      assert.equal(broadcasted, false);
    } finally {
      ChatMessageModel.create = originalCreate;
    }
  });
});
