import type { MeetingRole } from "./sessionStore.ts";

export interface IceCandidateLike {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

/**
 * Deterministic perfect-negotiation politeness for 1:1 calls:
 * GUEST yields on simultaneous offer glare; HOST is impolite.
 * Falls back to lexicographic participantId comparison if roles ever match.
 */
export function isPolitePeer(
  selfRole: MeetingRole,
  selfParticipantId: string,
  peerParticipantId: string,
): boolean {
  if (selfRole === "GUEST") {
    return true;
  }
  if (selfRole === "HOST") {
    return false;
  }
  return selfParticipantId.localeCompare(peerParticipantId) < 0;
}

export function shouldIgnoreOffer(params: {
  polite: boolean;
  makingOffer: boolean;
  signalingState: string;
  isSettingRemoteAnswerPending: boolean;
}): boolean {
  const offerCollision =
    params.makingOffer ||
    params.signalingState !== "stable" ||
    params.isSettingRemoteAnswerPending;
  return !params.polite && offerCollision;
}

export class IceCandidateBuffer<T = IceCandidateLike> {
  private readonly queue: T[] = [];

  get length(): number {
    return this.queue.length;
  }

  enqueue(candidate: T): void {
    this.queue.push(candidate);
  }

  drain(): T[] {
    return this.queue.splice(0, this.queue.length);
  }

  clear(): void {
    this.queue.length = 0;
  }
}
