import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseInviteLink } from "../lib/inviteUrl.ts";
import {
  IceCandidateBuffer,
  isPolitePeer,
  shouldIgnoreOffer,
} from "../lib/webrtcLogic.ts";

describe("Phase 4 frontend invite URL & WebRTC negotiation logic", () => {
  it("parses valid full and relative invitation links and rejects malformed ones", () => {
    const full = parseInviteLink(
      "https://meetu.example.com/meeting/validRoomId_1234/join?token=abcdef1234567890abcd",
    );
    assert.deepEqual(full, {
      ok: true,
      roomId: "validRoomId_1234",
      token: "abcdef1234567890abcd",
    });

    const rel = parseInviteLink(
      "/meeting/validRoomId_1234/join?token=abcdef1234567890abcd",
    );
    assert.deepEqual(rel, {
      ok: true,
      roomId: "validRoomId_1234",
      token: "abcdef1234567890abcd",
    });

    assert.equal(parseInviteLink("").ok, false);
    assert.equal(parseInviteLink("javascript:alert(1)").ok, false);
    assert.equal(
      parseInviteLink("https://meetu.example.com/meeting/short/join?token=abc")
        .ok,
      false,
    );
    assert.equal(
      parseInviteLink("https://meetu.example.com/meeting/validRoomId_1234/join")
        .ok,
      false,
    );
  });

  it("determines deterministic polite peer and resolves offer glare cleanly", () => {
    assert.equal(isPolitePeer("GUEST", "pt_a", "pt_b"), true);
    assert.equal(isPolitePeer("HOST", "pt_a", "pt_b"), false);

    // Polite peer accepts colliding offer (rolls back local offer).
    assert.equal(
      shouldIgnoreOffer({
        polite: true,
        makingOffer: true,
        signalingState: "have-local-offer",
        isSettingRemoteAnswerPending: false,
      }),
      false,
    );

    // Impolite peer ignores colliding offer during glare.
    assert.equal(
      shouldIgnoreOffer({
        polite: false,
        makingOffer: true,
        signalingState: "stable",
        isSettingRemoteAnswerPending: false,
      }),
      true,
    );

    // Impolite peer accepts non-colliding offer.
    assert.equal(
      shouldIgnoreOffer({
        polite: false,
        makingOffer: false,
        signalingState: "stable",
        isSettingRemoteAnswerPending: false,
      }),
      false,
    );
  });

  it("queues early ICE candidates in order and drains cleanly", () => {
    const buffer = new IceCandidateBuffer<{ candidate: string }>();
    buffer.enqueue({ candidate: "c1" });
    buffer.enqueue({ candidate: "c2" });
    assert.equal(buffer.length, 2);

    assert.deepEqual(buffer.drain(), [{ candidate: "c1" }, { candidate: "c2" }]);
    assert.equal(buffer.length, 0);

    buffer.enqueue({ candidate: "c3" });
    buffer.clear();
    assert.equal(buffer.length, 0);
  });
});
