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
import { MeetingModel } from "../src/models/meeting.model.js";
import { ParticipantModel } from "../src/models/participant.model.js";
import { MeetingService } from "../src/modules/meetings/meeting.service.js";
import { SlidingWindowLimiter } from "../src/realtime/rateLimiter.js";
import type { SocketAckResponse } from "../src/realtime/signaling.schemas.js";
import { createRealtimeGateway } from "../src/realtime/socketServer.js";
import { signSocketToken } from "../src/utils/tokens.js";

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

function toIsolatedSignalingMongoUri(baseUri: string): string {
  const parsed = new URL(baseUri);
  parsed.pathname = "/one_to_one_video_signaling_test";
  return parsed.toString();
}

function extractInviteToken(inviteUrl: string): string {
  const token = new URL(inviteUrl).searchParams.get("token");
  assert.ok(token);
  return token;
}

function connectSocket(
  port: number,
  token?: string,
): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = createClient(`http://127.0.0.1:${port}`, {
      transports: ["websocket"],
      reconnection: false,
      timeout: 3000,
      auth: token ? { token } : undefined,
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
    if (payload === undefined) {
      socket.emit(event, (res: SocketAckResponse<T>) => resolve(res));
    } else {
      socket.emit(event, payload, (res: SocketAckResponse<T>) => resolve(res));
    }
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

describe("Phase 3 rate limiter unit", () => {
  it("enforces sliding window counts and resets after window elapses", () => {
    const limiter = new SlidingWindowLimiter();
    assert.equal(limiter.allow("s1:sdp", 2, 1000, 100), true);
    assert.equal(limiter.allow("s1:sdp", 2, 1000, 200), true);
    assert.equal(limiter.allow("s1:sdp", 2, 1000, 300), false);
    assert.equal(limiter.allow("s1:sdp", 2, 1000, 1150), true);
  });
});

describe("Phase 3 Socket.IO signaling & isolation", () => {
  let baseUrl: string;
  let port: number;
  let httpServer: http.Server;
  let closeRealtime: () => Promise<void>;
  let signingSecret: string;

  async function setupHttpAndSocket(reconnectGraceSeconds = 45): Promise<void> {
    const baseMongoUri = process.env.MONGODB_URI!;
    const testEnv = parseEnv({
      NODE_ENV: "test",
      PORT: "4000",
      WEB_ORIGIN: "https://meetu.example.com",
      PUBLIC_API_URL: "https://api.meetu.example.com",
      MONGODB_URI: toIsolatedSignalingMongoUri(baseMongoUri),
      SESSION_SIGNING_SECRET: "phase3-test-signing-secret-0123456789abcdef",
      TOKEN_HASH_PEPPER: "phase3-test-token-pepper-0123456789abcdef",
      INVITE_TTL_MINUTES: "60",
      ROOM_MAX_PARTICIPANTS: "2",
      RECONNECT_GRACE_SECONDS: "45",
    });
    signingSecret = testEnv.sessionSigningSecret;

    const meetingService = new MeetingService(testEnv);
    const app = createApp({
      env: testEnv,
      getReadiness: getMongoReadiness,
      meetingService,
    });
    httpServer = http.createServer(app);
    const gateway = createRealtimeGateway(httpServer, {
      allowedOrigins: testEnv.webOrigins,
      sessionSigningSecret: testEnv.sessionSigningSecret,
      reconnectGraceSeconds,
    });
    meetingService.setRealtimePublisher(gateway.publisher);
    closeRealtime = () => gateway.publisher.close();

    await new Promise<void>((resolve) => httpServer.listen(0, resolve));
    port = (httpServer.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
  }

  async function teardownHttpAndSocket(): Promise<void> {
    await closeRealtime();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }

  before(async () => {
    loadDotEnvIfPresent();
    const baseMongoUri = process.env.MONGODB_URI;
    assert.ok(baseMongoUri, "MONGODB_URI must be set for Phase 3 tests");
    await connectMongo(toIsolatedSignalingMongoUri(baseMongoUri));
    await MeetingModel.syncIndexes();
    await ParticipantModel.syncIndexes();
    await setupHttpAndSocket(45);
  });

  beforeEach(async () => {
    await ParticipantModel.deleteMany({});
    await MeetingModel.deleteMany({});
  });

  after(async () => {
    await teardownHttpAndSocket();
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
        participant: { participantId: string };
        participantSessionToken: string;
        socketToken: string;
      },
      guest: guestJoin.body.data as {
        participant: { participantId: string };
        participantSessionToken: string;
        socketToken: string;
      },
    };
  }

  it("rejects missing, tampered, expired, or non-member socket tokens", async () => {
    await assert.rejects(() => connectSocket(port), /UNAUTHORIZED/);

    const forged = signSocketToken(
      {
        roomId: "nonexistentRoom_1234",
        participantId: "pt_forged1234",
        role: "HOST",
      },
      "wrong-signing-secret-0123456789abcdef",
      60,
    );
    await assert.rejects(() => connectSocket(port, forged), /UNAUTHORIZED/);

    const expired = signSocketToken(
      {
        roomId: "nonexistentRoom_1234",
        participantId: "pt_expired123",
        role: "HOST",
      },
      signingSecret,
      -5,
    );
    await assert.rejects(() => connectSocket(port, expired), /UNAUTHORIZED/);

    const missingMeetingToken = signSocketToken(
      {
        roomId: "nonexistentRoom_1234",
        participantId: "pt_ghost12345",
        role: "HOST",
      },
      signingSecret,
      60,
    );
    await assert.rejects(
      () => connectSocket(port, missingMeetingToken),
      /MEETING_UNAVAILABLE/,
    );
  });

  it("relays offer, answer, ICE candidates, and state strictly between room peers with full room isolation", async () => {
    const roomA = await createAndJoinPair("Room A");
    const roomB = await createAndJoinPair("Room B");

    const hostA = await connectSocket(port, roomA.host.socketToken);
    const guestA = await connectSocket(port, roomA.guest.socketToken);
    const hostB = await connectSocket(port, roomB.host.socketToken);

    try {
      // Signaling before room:join must be rejected.
      const preJoin = await emitWithAck(hostA, "webrtc:offer", {
        roomId: roomA.roomId,
        targetParticipantId: roomA.guest.participant.participantId,
        negotiationId: "neg-0",
        description: { type: "offer", sdp: "v=0\r\n" },
      });
      assert.equal(preJoin.ok, false);
      if (!preJoin.ok) assert.equal(preJoin.error.code, "NOT_IN_ROOM");

      // Joining an arbitrary roomId must fail.
      const wrongRoomJoin = await emitWithAck(hostA, "room:join", {
        roomId: roomB.roomId,
      });
      assert.equal(wrongRoomJoin.ok, false);
      if (!wrongRoomJoin.ok) assert.equal(wrongRoomJoin.error.code, "FORBIDDEN");

      // Authorized room joins.
      const hostJoinedP = waitForEvent(hostA, "room:joined");
      const ackHostA = await emitWithAck(hostA, "room:join", {
        roomId: roomA.roomId,
      });
      assert.equal(ackHostA.ok, true);
      await hostJoinedP;

      const peerJoinedNotice = waitForEvent<{ participant: { participantId: string } }>(
        hostA,
        "participant:joined",
      );
      const ackGuestA = await emitWithAck(guestA, "room:join", {
        roomId: roomA.roomId,
      });
      assert.equal(ackGuestA.ok, true);
      const joinedNotice = await peerJoinedNotice;
      assert.equal(
        joinedNotice.participant.participantId,
        roomA.guest.participant.participantId,
      );

      const ackHostB = await emitWithAck(hostB, "room:join", {
        roomId: roomB.roomId,
      });
      assert.equal(ackHostB.ok, true);

      let roomBLeaked = false;
      hostB.on("webrtc:offer", () => {
        roomBLeaked = true;
      });
      hostB.on("webrtc:answer", () => {
        roomBLeaked = true;
      });
      hostB.on("webrtc:ice-candidate", () => {
        roomBLeaked = true;
      });
      hostB.on("participant:state", () => {
        roomBLeaked = true;
      });

      // Offer A -> Guest A
      const offerReceivedP = waitForEvent<{
        fromParticipantId: string;
        negotiationId: string;
        description: { type: string; sdp: string };
      }>(guestA, "webrtc:offer");
      const offerAck = await emitWithAck(hostA, "webrtc:offer", {
        roomId: roomA.roomId,
        targetParticipantId: roomA.guest.participant.participantId,
        negotiationId: "neg-1",
        description: { type: "offer", sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n" },
      });
      assert.equal(offerAck.ok, true);
      const offerMsg = await offerReceivedP;
      assert.equal(
        offerMsg.fromParticipantId,
        roomA.host.participant.participantId,
      );
      assert.equal(offerMsg.negotiationId, "neg-1");

      // Answer Guest A -> Host A
      const answerReceivedP = waitForEvent<{
        fromParticipantId: string;
        negotiationId: string;
      }>(hostA, "webrtc:answer");
      const answerAck = await emitWithAck(guestA, "webrtc:answer", {
        roomId: roomA.roomId,
        targetParticipantId: roomA.host.participant.participantId,
        negotiationId: "neg-1",
        description: { type: "answer", sdp: "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n" },
      });
      assert.equal(answerAck.ok, true);
      const answerMsg = await answerReceivedP;
      assert.equal(
        answerMsg.fromParticipantId,
        roomA.guest.participant.participantId,
      );

      // ICE Candidate Host A -> Guest A
      const iceP = waitForEvent<{
        fromParticipantId: string;
        candidate: { candidate: string };
      }>(guestA, "webrtc:ice-candidate");
      const iceAck = await emitWithAck(hostA, "webrtc:ice-candidate", {
        roomId: roomA.roomId,
        targetParticipantId: roomA.guest.participant.participantId,
        candidate: {
          candidate: "candidate:1 1 UDP 2122252543 192.0.2.1 54400 typ host",
          sdpMid: "0",
          sdpMLineIndex: 0,
        },
      });
      assert.equal(iceAck.ok, true);
      const iceMsg = await iceP;
      assert.equal(
        iceMsg.fromParticipantId,
        roomA.host.participant.participantId,
      );

      // Participant state update
      const stateP = waitForEvent<{
        participantId: string;
        audioEnabled: boolean;
        videoEnabled: boolean;
      }>(hostA, "participant:state");
      const stateAck = await emitWithAck(guestA, "participant:state", {
        roomId: roomA.roomId,
        audioEnabled: false,
        videoEnabled: true,
      });
      assert.equal(stateAck.ok, true);
      const stateMsg = await stateP;
      assert.equal(
        stateMsg.participantId,
        roomA.guest.participant.participantId,
      );
      assert.equal(stateMsg.audioEnabled, false);

      // Cross-room relay attempt must fail.
      const crossRoom = await emitWithAck(hostA, "webrtc:offer", {
        roomId: roomA.roomId,
        targetParticipantId: roomB.host.participant.participantId,
        negotiationId: "neg-cross",
        description: { type: "offer", sdp: "v=0\r\n" },
      });
      assert.equal(crossRoom.ok, false);
      if (!crossRoom.ok) assert.equal(crossRoom.error.code, "FORBIDDEN");

      // Self-target relay must fail.
      const selfRelay = await emitWithAck(hostA, "webrtc:offer", {
        roomId: roomA.roomId,
        targetParticipantId: roomA.host.participant.participantId,
        negotiationId: "neg-self",
        description: { type: "offer", sdp: "v=0\r\n" },
      });
      assert.equal(selfRelay.ok, false);
      if (!selfRelay.ok) assert.equal(selfRelay.error.code, "INVALID_TARGET");

      // Oversized & spoofed payloads must fail validation.
      const oversized = await emitWithAck(hostA, "webrtc:offer", {
        roomId: roomA.roomId,
        targetParticipantId: roomA.guest.participant.participantId,
        negotiationId: "neg-big",
        description: { type: "offer", sdp: "x".repeat(70_000) },
      });
      assert.equal(oversized.ok, false);
      if (!oversized.ok) assert.equal(oversized.error.code, "VALIDATION_ERROR");

      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal(roomBLeaked, false);
    } finally {
      hostA.close();
      guestA.close();
      hostB.close();
    }
  });

  it("handles disconnect/reconnect without duplicating participants and broadcasts leave/end from REST", async () => {
    const room = await createAndJoinPair("Reconnect & Lifecycle");
    const host = await connectSocket(port, room.host.socketToken);
    let guest = await connectSocket(port, room.guest.socketToken);

    try {
      await emitWithAck(host, "room:join", { roomId: room.roomId });
      await emitWithAck(guest, "room:join", { roomId: room.roomId });

      // Brief disconnect transitions guest to RECONNECTING without deleting/duplicating.
      const reconnectingP = waitForEvent<{ participantId: string }>(
        host,
        "participant:reconnecting",
      );
      guest.close();
      const reconnectingEvt = await reconnectingP;
      assert.equal(
        reconnectingEvt.participantId,
        room.guest.participant.participantId,
      );

      // Reconnect via REST + fresh Socket.IO connection.
      const reconnectRes = await request(baseUrl)
        .post(`/api/v1/meetings/${room.roomId}/join`)
        .send({
          mode: "reconnect",
          participantSessionToken: room.guest.participantSessionToken,
        })
        .expect(200);
      assert.equal(
        reconnectRes.body.data.participant.participantId,
        room.guest.participant.participantId,
      );

      guest = await connectSocket(port, reconnectRes.body.data.socketToken);
      const rejoinedAck = await emitWithAck(guest, "room:join", {
        roomId: room.roomId,
      });
      assert.equal(rejoinedAck.ok, true);

      const dbCount = await ParticipantModel.countDocuments({});
      assert.equal(dbCount, 2);

      // Intentional REST leave notifies host.
      const leftP = waitForEvent<{ participantId: string; reason: string }>(
        host,
        "participant:left",
      );
      await request(baseUrl)
        .post(`/api/v1/meetings/${room.roomId}/leave`)
        .set("Authorization", `Bearer ${room.guest.participantSessionToken}`)
        .expect(200);
      const leftEvt = await leftP;
      assert.equal(leftEvt.participantId, room.guest.participant.participantId);
      assert.equal(leftEvt.reason, "LEFT");
    } finally {
      host.close();
      guest.close();
    }

    // Separate room for host-only end broadcast verification.
    const endRoom = await createAndJoinPair("Host End Room");
    const host2 = await connectSocket(port, endRoom.host.socketToken);
    const guest2 = await connectSocket(port, endRoom.guest.socketToken);
    try {
      await emitWithAck(host2, "room:join", { roomId: endRoom.roomId });
      await emitWithAck(guest2, "room:join", { roomId: endRoom.roomId });

      const endedP = waitForEvent<{ roomId: string; endedAt: string }>(
        guest2,
        "meeting:ended",
      );
      await request(baseUrl)
        .post(`/api/v1/meetings/${endRoom.roomId}/end`)
        .set("Authorization", `Bearer ${endRoom.host.participantSessionToken}`)
        .expect(200);
      const endedEvt = await endedP;
      assert.equal(endedEvt.roomId, endRoom.roomId);
      assert.ok(endedEvt.endedAt);

      // Future socket handshake against ended room must be rejected.
      await assert.rejects(
        () => connectSocket(port, endRoom.guest.socketToken),
        /MEETING_UNAVAILABLE/,
      );
    } finally {
      host2.close();
      guest2.close();
    }
  });

  it("finalizes disconnected participant as LEFT when grace timeout elapses", async () => {
    await teardownHttpAndSocket();
    await setupHttpAndSocket(0.25);

    try {
      const room = await createAndJoinPair("Timeout Room");
      const host = await connectSocket(port, room.host.socketToken);
      const guest = await connectSocket(port, room.guest.socketToken);

      try {
        await emitWithAck(host, "room:join", { roomId: room.roomId });
        await emitWithAck(guest, "room:join", { roomId: room.roomId });

        const leftTimeoutP = waitForEvent<{
          participantId: string;
          reason: string;
        }>(host, "participant:left");
        guest.close();

        const evt = await leftTimeoutP;
        assert.equal(evt.participantId, room.guest.participant.participantId);
        assert.equal(evt.reason, "TIMEOUT");

        const dbGuest = await ParticipantModel.findOne({
          participantId: room.guest.participant.participantId,
        }).lean();
        assert.equal(dbGuest?.status, "LEFT");
      } finally {
        host.close();
        guest.close();
      }
    } finally {
      await teardownHttpAndSocket();
      await setupHttpAndSocket(45);
    }
  });
});
