import {
  IceCandidateBuffer,
  isPolitePeer,
  shouldIgnoreOffer,
} from "./webrtcLogic.ts";
import type { MeetingRole } from "./sessionStore.ts";

export interface SignalingDescription {
  type: "offer" | "answer";
  sdp: string;
}

export interface PeerConnectionCallbacks {
  onSendOffer: (
    targetParticipantId: string,
    negotiationId: string,
    description: { type: "offer"; sdp: string },
  ) => void;
  onSendAnswer: (
    targetParticipantId: string,
    negotiationId: string,
    description: { type: "answer"; sdp: string },
  ) => void;
  onSendIceCandidate: (
    targetParticipantId: string,
    candidate: RTCIceCandidateInit,
  ) => void;
  onRemoteStream: (stream: MediaStream) => void;
  onConnectionStateChange: (state: RTCPeerConnectionState) => void;
  onIceConnectionStateChange: (state: RTCIceConnectionState) => void;
}

export class PeerConnectionManager {
  private readonly pc: RTCPeerConnection;
  private readonly remoteStream: MediaStream;
  private readonly iceQueue = new IceCandidateBuffer<RTCIceCandidateInit>();
  private readonly polite: boolean;
  private readonly targetParticipantId: string;
  private readonly callbacks: PeerConnectionCallbacks;

  private makingOffer = false;
  private ignoreOffer = false;
  private isSettingRemoteAnswerPending = false;
  private disposed = false;

  constructor(options: {
    iceServers: RTCIceServer[];
    selfRole: MeetingRole;
    selfParticipantId: string;
    targetParticipantId: string;
    callbacks: PeerConnectionCallbacks;
  }) {
    this.targetParticipantId = options.targetParticipantId;
    this.callbacks = options.callbacks;
    this.polite = isPolitePeer(
      options.selfRole,
      options.selfParticipantId,
      options.targetParticipantId,
    );

    this.remoteStream = new MediaStream();
    this.pc = new RTCPeerConnection({ iceServers: options.iceServers });

    this.pc.onnegotiationneeded = () => {
      void this.handleNegotiationNeeded();
    };

    this.pc.onicecandidate = (event) => {
      if (this.disposed || !event.candidate) {
        return;
      }
      this.callbacks.onSendIceCandidate(
        this.targetParticipantId,
        event.candidate.toJSON(),
      );
    };

    this.pc.ontrack = (event) => {
      if (this.disposed) {
        return;
      }
      const stream = event.streams[0];
      if (stream) {
        for (const track of stream.getTracks()) {
          if (!this.remoteStream.getTracks().some((t) => t.id === track.id)) {
            this.remoteStream.addTrack(track);
          }
        }
      } else if (
        !this.remoteStream.getTracks().some((t) => t.id === event.track.id)
      ) {
        this.remoteStream.addTrack(event.track);
      }
      this.callbacks.onRemoteStream(this.remoteStream);
    };

    this.pc.onconnectionstatechange = () => {
      if (!this.disposed) {
        this.callbacks.onConnectionStateChange(this.pc.connectionState);
      }
    };

    this.pc.oniceconnectionstatechange = () => {
      if (!this.disposed) {
        this.callbacks.onIceConnectionStateChange(this.pc.iceConnectionState);
      }
    };
  }

  getPeerId(): string {
    return this.targetParticipantId;
  }

  getConnectionState(): RTCPeerConnectionState {
    return this.pc.connectionState;
  }

  attachLocalStream(stream: MediaStream | null): void {
    if (this.disposed || !stream) {
      return;
    }
    const existingTrackIds = new Set(
      this.pc
        .getSenders()
        .map((sender) => sender.track?.id)
        .filter((id): id is string => Boolean(id)),
    );
    for (const track of stream.getTracks()) {
      if (!existingTrackIds.has(track.id)) {
        this.pc.addTrack(track, stream);
      }
    }
  }

  private async handleNegotiationNeeded(): Promise<void> {
    if (this.disposed) {
      return;
    }
    try {
      this.makingOffer = true;
      await this.pc.setLocalDescription();
      const desc = this.pc.localDescription;
      if (!this.disposed && desc && desc.type === "offer" && desc.sdp) {
        this.callbacks.onSendOffer(
          this.targetParticipantId,
          crypto.randomUUID(),
          { type: "offer", sdp: desc.sdp },
        );
      }
    } catch {
      // Negotiation failures surface through connection state monitoring.
    } finally {
      this.makingOffer = false;
    }
  }

  async handleRemoteDescription(
    description: SignalingDescription,
  ): Promise<void> {
    if (this.disposed) {
      return;
    }

    if (description.type === "offer") {
      this.ignoreOffer = shouldIgnoreOffer({
        polite: this.polite,
        makingOffer: this.makingOffer,
        signalingState: this.pc.signalingState,
        isSettingRemoteAnswerPending: this.isSettingRemoteAnswerPending,
      });
      if (this.ignoreOffer) {
        return;
      }
    } else {
      this.ignoreOffer = false;
    }

    this.isSettingRemoteAnswerPending = description.type === "answer";
    try {
      await this.pc.setRemoteDescription(description);
    } finally {
      this.isSettingRemoteAnswerPending = false;
    }

    await this.flushIceCandidates();

    if (!this.disposed && description.type === "offer") {
      await this.pc.setLocalDescription();
      const local = this.pc.localDescription;
      if (!this.disposed && local && local.type === "answer" && local.sdp) {
        this.callbacks.onSendAnswer(
          this.targetParticipantId,
          crypto.randomUUID(),
          { type: "answer", sdp: local.sdp },
        );
      }
    }
  }

  async handleRemoteIceCandidate(
    candidate: RTCIceCandidateInit,
  ): Promise<void> {
    if (this.disposed) {
      return;
    }
    if (!this.pc.remoteDescription || this.isSettingRemoteAnswerPending) {
      this.iceQueue.enqueue(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(candidate);
    } catch {
      if (!this.ignoreOffer) {
        // Ignore stale ICE candidates from superseded offers.
      }
    }
  }

  private async flushIceCandidates(): Promise<void> {
    const queued = this.iceQueue.drain();
    for (const candidate of queued) {
      if (this.disposed) {
        return;
      }
      try {
        await this.pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale candidate errors during negotiation race recovery.
      }
    }
  }

  async restartIce(): Promise<void> {
    if (this.disposed || this.pc.signalingState === "closed") {
      return;
    }
    if (typeof this.pc.restartIce === "function") {
      this.pc.restartIce();
    }
    if (this.pc.signalingState === "stable" && !this.makingOffer) {
      try {
        this.makingOffer = true;
        const offer = await this.pc.createOffer({ iceRestart: true });
        await this.pc.setLocalDescription(offer);
        const local = this.pc.localDescription;
        if (!this.disposed && local && local.type === "offer" && local.sdp) {
          this.callbacks.onSendOffer(
            this.targetParticipantId,
            crypto.randomUUID(),
            { type: "offer", sdp: local.sdp },
          );
        }
      } catch {
        // Handled via connectionState.
      } finally {
        this.makingOffer = false;
      }
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.iceQueue.clear();
    this.pc.onnegotiationneeded = null;
    this.pc.onicecandidate = null;
    this.pc.ontrack = null;
    this.pc.onconnectionstatechange = null;
    this.pc.oniceconnectionstatechange = null;
    try {
      this.pc.close();
    } catch {
      // Ignore already closed peer connection.
    }
  }
}
