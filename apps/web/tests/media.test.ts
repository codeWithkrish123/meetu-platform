import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  acquireLocalMediaWithFallback,
  mapMediaError,
} from "../lib/media.ts";

describe("Phase 6 frontend media error mapping & fallback", () => {
  it("maps standard browser media errors to safe actionable messages", () => {
    const denied = new Error("Permission denied");
    denied.name = "NotAllowedError";
    assert.equal(mapMediaError(denied).kind, "PERMISSION_DENIED");

    const notFound = new Error("No camera");
    notFound.name = "NotFoundError";
    assert.equal(mapMediaError(notFound).kind, "DEVICE_NOT_FOUND");

    const busy = new Error("Device in use");
    busy.name = "NotReadableError";
    assert.equal(mapMediaError(busy).kind, "DEVICE_IN_USE");

    const constrained = new Error("Overconstrained");
    constrained.name = "OverconstrainedError";
    assert.equal(mapMediaError(constrained).kind, "CONSTRAINT_ERROR");
  });

  it("falls back to audio-only when camera fails during combined media request", async () => {
    const origWindow = globalThis.window;
    const origNavigator = globalThis.navigator;
    const origRTCPeerConnection = globalThis.RTCPeerConnection;

    const fakeAudioStream = { getTracks: () => [] } as unknown as MediaStream;
    let calls = 0;

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { isSecureContext: true },
    });
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      configurable: true,
      value: function MockPeerConnection() {},
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          async getUserMedia(constraints: {
            audio?: unknown;
            video?: unknown;
          }) {
            calls += 1;
            if (constraints.audio && constraints.video) {
              const err = new Error("Requested device not found");
              err.name = "NotFoundError";
              throw err;
            }
            if (constraints.audio && !constraints.video) {
              return fakeAudioStream;
            }
            throw new Error("Unexpected constraints");
          },
        },
      },
    });

    try {
      const result = await acquireLocalMediaWithFallback({
        audio: true,
        video: true,
      });
      assert.equal(calls, 2);
      assert.equal(result.stream, fakeAudioStream);
      assert.equal(result.audioEnabled, true);
      assert.equal(result.videoEnabled, false);
      assert.equal(result.error?.kind, "DEVICE_NOT_FOUND");
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: origWindow,
      });
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: origNavigator,
      });
      Object.defineProperty(globalThis, "RTCPeerConnection", {
        configurable: true,
        value: origRTCPeerConnection,
      });
    }
  });
});
