import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createMeetingBodySchema,
  joinMeetingBodySchema,
  roomIdParamsSchema,
} from "../src/modules/meetings/meeting.schemas.js";
import {
  buildIceServers,
  generateCapabilityToken,
  generateParticipantId,
  generateRoomId,
  hashCapabilityToken,
  resolveIceServers,
  signSocketToken,
  verifyCapabilityToken,
  verifySocketToken,
} from "../src/utils/tokens.js";

describe("Phase 2 tokens, ICE config, and schemas", () => {
  it("generates distinct high-entropy room IDs, participant IDs, and tokens", () => {
    const r1 = generateRoomId();
    const r2 = generateRoomId();
    const p1 = generateParticipantId();
    const t1 = generateCapabilityToken();

    assert.notEqual(r1, r2);
    assert.ok(r1.length >= 20);
    assert.match(p1, /^pt_[A-Za-z0-9_-]{12,}$/);
    assert.ok(t1.length >= 32);
  });

  it("hashes capability tokens with pepper and verifies in constant time", () => {
    const pepper = "test-pepper-secret-0123456789abcdef";
    const token = generateCapabilityToken();
    const hash = hashCapabilityToken(token, pepper);

    assert.notEqual(hash, token);
    assert.equal(hash.length, 64);
    assert.equal(verifyCapabilityToken(token, hash, pepper), true);
    assert.equal(verifyCapabilityToken(`${token}x`, hash, pepper), false);
    assert.equal(verifyCapabilityToken(token, hash, "different-pepper"), false);
    assert.equal(verifyCapabilityToken("", hash, pepper), false);
  });

  it("signs and verifies short-lived socket tokens and rejects tampering or expiry", () => {
    const secret = "test-signing-secret-0123456789abcdef";
    const token = signSocketToken(
      { roomId: "room_abcdefghijkl", participantId: "pt_1234", role: "HOST" },
      secret,
      60,
    );

    const decoded = verifySocketToken(token, secret);
    assert.ok(decoded);
    assert.equal(decoded.roomId, "room_abcdefghijkl");
    assert.equal(decoded.participantId, "pt_1234");
    assert.equal(decoded.role, "HOST");

    assert.equal(verifySocketToken(token, "wrong-secret"), null);
    assert.equal(verifySocketToken(`${token}tampered`, secret), null);

    const expired = signSocketToken(
      { roomId: "room_abcdefghijkl", participantId: "pt_1234", role: "GUEST" },
      secret,
      -5,
    );
    assert.equal(verifySocketToken(expired, secret), null);
  });

  it("builds ICE servers safely from server-side config", () => {
    assert.deepEqual(
      buildIceServers({
        stunUrls: [],
        turnUrl: "",
        turnUsername: "",
        turnCredential: "",
      }),
      [],
    );

    assert.deepEqual(
      buildIceServers({
        stunUrls: ["stun:stun.example.com:3478"],
        turnUrl: "turn:turn.example.com:3478",
        turnUsername: "u1",
        turnCredential: "p1",
      }),
      [
        { urls: ["stun:stun.example.com:3478"] },
        {
          urls: "turn:turn.example.com:3478",
          username: "u1",
          credential: "p1",
        },
      ],
    );
  });

  it("resolves ephemeral Cloudflare TURN credentials and falls back cleanly on errors", async () => {
    const baseCfg = {
      stunUrls: ["stun:stun.cloudflare.com:3478"],
      turnUrl: "",
      turnUsername: "",
      turnCredential: "",
      cloudflareTurnKeyId: "turn-key-123",
      cloudflareTurnApiToken: "turn-secret-token",
      cloudflareTurnTtlSeconds: 3600,
    };

    const okServers = await resolveIceServers(baseCfg, async (url, init) => {
      assert.equal(
        url,
        "https://rtc.live.cloudflare.com/v1/turn/keys/turn-key-123/credentials/generate-ice-servers",
      );
      assert.equal(init?.method, "POST");
      return new Response(
        JSON.stringify({
          iceServers: [
            { urls: ["stun:stun.cloudflare.com:3478"] },
            {
              urls: ["turns:turn.cloudflare.com:5349?transport=tcp"],
              username: "ephemeral-user",
              credential: "ephemeral-pass",
            },
          ],
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    });
    assert.equal(okServers.length, 2);
    assert.equal(okServers[1]?.username, "ephemeral-user");

    // HTTP failure falls back to static STUN config
    const httpFallback = await resolveIceServers(
      baseCfg,
      async () => new Response("Unauthorized", { status: 401 }),
    );
    assert.deepEqual(httpFallback, [{ urls: ["stun:stun.cloudflare.com:3478"] }]);

    // Network/timeout rejection falls back to static STUN config
    const errFallback = await resolveIceServers(baseCfg, async () => {
      throw new Error("Network timeout");
    });
    assert.deepEqual(errFallback, [{ urls: ["stun:stun.cloudflare.com:3478"] }]);
  });

  it("validates roomId, create, and discriminated join schemas", () => {
    assert.equal(
      roomIdParamsSchema.safeParse({ roomId: "bad/../../path" }).success,
      false,
    );
    assert.equal(
      roomIdParamsSchema.safeParse({ roomId: "validRoomId_1234" }).success,
      true,
    );
    assert.equal(
      createMeetingBodySchema.safeParse({ title: "   " }).success,
      false,
    );
    assert.equal(
      joinMeetingBodySchema.safeParse({
        mode: "guest",
        inviteToken: "short",
        displayName: "Bob",
      }).success,
      false,
    );
    assert.equal(
      joinMeetingBodySchema.safeParse({
        mode: "reconnect",
        participantSessionToken: "a".repeat(24),
      }).success,
      true,
    );
  });
});
