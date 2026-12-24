import assert from "node:assert/strict";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { Express } from "express";
import mongoose from "mongoose";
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
import { hashCapabilityToken } from "../src/utils/tokens.js";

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
  parsed.pathname = "/one_to_one_video_test";
  return parsed.toString();
}

function extractInviteToken(inviteUrl: string): string {
  const parsed = new URL(inviteUrl);
  const token = parsed.searchParams.get("token");
  assert.ok(token, "inviteUrl must include token query parameter");
  return token;
}

describe("Phase 2 room lifecycle & secure invitation API", () => {
  let app: Express;
  let pepper: string;

  before(async () => {
    loadDotEnvIfPresent();
    const baseMongoUri = process.env.MONGODB_URI;
    assert.ok(
      baseMongoUri,
      "MONGODB_URI must be configured in .env or environment to run Phase 2 integration tests",
    );

    const testEnv = parseEnv({
      NODE_ENV: "test",
      PORT: "4000",
      WEB_ORIGIN: "https://meetu.example.com",
      PUBLIC_API_URL: "https://api.meetu.example.com",
      MONGODB_URI: toIsolatedTestMongoUri(baseMongoUri),
      SESSION_SIGNING_SECRET: "phase2-test-signing-secret-0123456789abcdef",
      TOKEN_HASH_PEPPER: "phase2-test-token-pepper-0123456789abcdef",
      STUN_URLS: "stun:stun.example.com:3478",
      INVITE_TTL_MINUTES: "60",
      ROOM_MAX_PARTICIPANTS: "2",
      RECONNECT_GRACE_SECONDS: "45",
    });

    pepper = testEnv.tokenHashPepper;
    await connectMongo(testEnv.mongodbUri);
    await MeetingModel.syncIndexes();
    await ParticipantModel.syncIndexes();

    const meetingService = new MeetingService(testEnv);
    app = createApp({
      env: testEnv,
      getReadiness: getMongoReadiness,
      meetingService,
    });
  });

  beforeEach(async () => {
    await ParticipantModel.deleteMany({});
    await MeetingModel.deleteMany({});
  });

  after(async () => {
    await ParticipantModel.deleteMany({});
    await MeetingModel.deleteMany({});
    await disconnectMongo();
  });

  it("creates a room with hashed capabilities and safe public metadata", async () => {
    const createRes = await request(app)
      .post("/api/v1/meetings")
      .send({ title: "Architecture sync", hostDisplayName: "Alice" })
      .expect(201);

    const { meeting, inviteUrl, hostToken } = createRes.body.data;
    assert.equal(meeting.title, "Architecture sync");
    assert.equal(meeting.status, "WAITING");
    assert.equal(meeting.maxParticipants, 2);
    assert.ok(hostToken.length >= 32);
    assert.ok(inviteUrl.startsWith(`https://meetu.example.com/meeting/${meeting.roomId}/join?token=`));

    const inviteToken = extractInviteToken(inviteUrl);
    assert.notEqual(inviteToken, hostToken);

    // Public response must never contain hashes or internal Mongo IDs.
    const serializedCreate = JSON.stringify(createRes.body);
    assert.ok(!serializedCreate.includes("inviteTokenHash"));
    assert.ok(!serializedCreate.includes("hostCapabilityHash"));

    const metaRes = await request(app)
      .get(`/api/v1/meetings/${meeting.roomId}`)
      .expect(200);
    assert.equal(metaRes.body.data.meeting.roomId, meeting.roomId);
    assert.equal(metaRes.body.data.meeting.status, "WAITING");
    const serializedMeta = JSON.stringify(metaRes.body);
    assert.ok(!serializedMeta.includes("inviteTokenHash"));
    assert.ok(!serializedMeta.includes("hostCapabilityHash"));
    assert.ok(!serializedMeta.includes("_id"));

    // Verify raw tokens are NOT stored in MongoDB.
    const dbDoc = await MeetingModel.findOne({ roomId: meeting.roomId }).lean();
    assert.ok(dbDoc);
    assert.notEqual(dbDoc.inviteTokenHash, inviteToken);
    assert.notEqual(dbDoc.hostCapabilityHash, hostToken);
    assert.equal(
      dbDoc.inviteTokenHash,
      hashCapabilityToken(inviteToken, pepper),
    );
    assert.equal(
      dbDoc.hostCapabilityHash,
      hashCapabilityToken(hostToken, pepper),
    );
  });

  it("rejects invalid create/join payloads and missing rooms safely", async () => {
    await request(app)
      .post("/api/v1/meetings")
      .send({ title: "   " })
      .expect(400);

    await request(app)
      .get("/api/v1/meetings/missingRoom_123456")
      .expect(404);

    const created = await request(app)
      .post("/api/v1/meetings")
      .send({ title: "Validation room" })
      .expect(201);
    const roomId = created.body.data.meeting.roomId;

    await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({
        mode: "guest",
        inviteToken: "invalid-token-of-sufficient-length",
        displayName: "Mallory",
      })
      .expect(401);
  });

  it("enforces two-participant capacity including concurrent joins and ignores spoofed role", async () => {
    const created = await request(app)
      .post("/api/v1/meetings")
      .send({ title: "1:1 Call", hostDisplayName: "Alice" })
      .expect(201);

    const { roomId } = created.body.data.meeting;
    const { hostToken, inviteUrl } = created.body.data;
    const inviteToken = extractInviteToken(inviteUrl);

    const hostJoin = await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "host", hostToken })
      .expect(200);
    assert.equal(hostJoin.body.data.participant.role, "HOST");
    assert.equal(hostJoin.body.data.participant.displayName, "Alice");
    assert.ok(hostJoin.body.data.socketToken);
    assert.deepEqual(hostJoin.body.data.iceServers, [
      { urls: ["stun:stun.example.com:3478"] },
    ]);

    // Race two guests for the single remaining slot: exactly one must win and one get ROOM_FULL.
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/v1/meetings/${roomId}/join`)
        .send({
          mode: "guest",
          inviteToken,
          displayName: "Bob",
          role: "HOST", // spoof attempt must be ignored
        }),
      request(app)
        .post(`/api/v1/meetings/${roomId}/join`)
        .send({
          mode: "guest",
          inviteToken,
          displayName: "Charlie",
        }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    const winner = r1.status === 200 ? r1 : r2;
    const loser = r1.status === 409 ? r1 : r2;
    assert.equal(winner.body.data.participant.role, "GUEST");
    assert.equal(loser.body.error.code, "ROOM_FULL");

    const dbMeeting = await MeetingModel.findOne({ roomId }).lean();
    assert.ok(dbMeeting);
    assert.equal(dbMeeting.activeParticipantIds.length, 2);
  });

  it("recovers existing participant on reconnect without duplication and handles expired grace", async () => {
    const created = await request(app)
      .post("/api/v1/meetings")
      .send({ title: "Reconnect room", hostDisplayName: "Alice" })
      .expect(201);

    const { roomId } = created.body.data.meeting;
    const { hostToken, inviteUrl } = created.body.data;
    const inviteToken = extractInviteToken(inviteUrl);

    await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "host", hostToken })
      .expect(200);

    const guestJoin = await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "guest", inviteToken, displayName: "Bob" })
      .expect(200);

    const guestId = guestJoin.body.data.participant.participantId;
    const guestSession = guestJoin.body.data.participantSessionToken;

    // Even when the room is full (2 active), valid reconnect must recover the same participantId.
    const reconnect = await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "reconnect", participantSessionToken: guestSession })
      .expect(200);
    assert.equal(reconnect.body.data.participant.participantId, guestId);

    const participantCount = await ParticipantModel.countDocuments({});
    assert.equal(participantCount, 2);

    // Simulate expired grace window while disconnected.
    await ParticipantModel.updateOne(
      { participantId: guestId },
      {
        $set: {
          status: "DISCONNECTED",
          reconnectUntil: new Date(Date.now() - 5000),
        },
      },
    );

    const expiredReconnect = await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "reconnect", participantSessionToken: guestSession })
      .expect(401);
    assert.equal(expiredReconnect.body.error.code, "RECONNECT_EXPIRED");
  });

  it("rejects expired invitations cleanly", async () => {
    const created = await request(app)
      .post("/api/v1/meetings")
      .send({ title: "Expired invite room" })
      .expect(201);

    const { roomId } = created.body.data.meeting;
    const inviteToken = extractInviteToken(created.body.data.inviteUrl);

    // Case 1: Host active, invite expired -> INVITE_EXPIRED.
    await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "host", hostToken: created.body.data.hostToken })
      .expect(200);

    await MeetingModel.updateOne(
      { roomId },
      { $set: { inviteExpiresAt: new Date(Date.now() - 1000) } },
    );

    const expiredRes = await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "guest", inviteToken, displayName: "Bob" })
      .expect(410);
    assert.equal(expiredRes.body.error.code, "INVITE_EXPIRED");
  });

  it("enforces host-only end, idempotent leave/end, and safe authorized roster access", async () => {
    const created = await request(app)
      .post("/api/v1/meetings")
      .send({ title: "Lifecycle room", hostDisplayName: "Alice" })
      .expect(201);

    const { roomId } = created.body.data.meeting;
    const { hostToken, inviteUrl } = created.body.data;
    const inviteToken = extractInviteToken(inviteUrl);

    const hostJoin = await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "host", hostToken })
      .expect(200);
    const hostSession = hostJoin.body.data.participantSessionToken;

    const guestJoin = await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "guest", inviteToken, displayName: "Bob" })
      .expect(200);
    const guestSession = guestJoin.body.data.participantSessionToken;

    // Unauthenticated roster/leave/end must fail.
    await request(app)
      .get(`/api/v1/meetings/${roomId}/participants`)
      .expect(401);

    // Guest cannot end meeting.
    const guestEnd = await request(app)
      .post(`/api/v1/meetings/${roomId}/end`)
      .set("Authorization", `Bearer ${guestSession}`)
      .expect(403);
    assert.equal(guestEnd.body.error.code, "FORBIDDEN");

    // Duplicate leave is idempotent.
    const leave1 = await request(app)
      .post(`/api/v1/meetings/${roomId}/leave`)
      .set("Authorization", `Bearer ${guestSession}`)
      .expect(200);
    assert.equal(leave1.body.data.participant.status, "LEFT");
    assert.ok(leave1.body.data.participant.leftAt);

    const leave2 = await request(app)
      .post(`/api/v1/meetings/${roomId}/leave`)
      .set("Authorization", `Bearer ${guestSession}`)
      .expect(200);
    assert.equal(leave2.body.data.participant.status, "LEFT");

    // Reconnect after intentional LEFT must be rejected.
    await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "reconnect", participantSessionToken: guestSession })
      .expect(409);

    // Host ends meeting idempotently.
    const end1 = await request(app)
      .post(`/api/v1/meetings/${roomId}/end`)
      .set("Authorization", `Bearer ${hostSession}`)
      .expect(200);
    assert.equal(end1.body.data.meeting.status, "ENDED");
    assert.ok(end1.body.data.meeting.endedAt);

    const end2 = await request(app)
      .post(`/api/v1/meetings/${roomId}/end`)
      .set("Authorization", `Bearer ${hostSession}`)
      .expect(200);
    assert.equal(end2.body.data.meeting.status, "ENDED");

    // New guest join after ENDED must be rejected.
    await request(app)
      .post(`/api/v1/meetings/${roomId}/join`)
      .send({ mode: "guest", inviteToken, displayName: "Late Guest" })
      .expect(410);

    // Host can still inspect safe participant history post-ENDED without hash leakage.
    const roster = await request(app)
      .get(`/api/v1/meetings/${roomId}/participants`)
      .set("Authorization", `Bearer ${hostSession}`)
      .expect(200);
    assert.equal(roster.body.data.participants.length, 2);
    const serializedRoster = JSON.stringify(roster.body);
    assert.ok(!serializedRoster.includes("sessionTokenHash"));
    assert.ok(!serializedRoster.includes("meetingId"));
    assert.ok(mongoose.Types.ObjectId.isValid((await MeetingModel.findOne({ roomId }))!._id));
  });
});
