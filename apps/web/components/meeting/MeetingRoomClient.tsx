"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import {
  ApiClientError,
  endMeeting,
  getChatHistory,
  getMeetingMetadata,
  joinMeeting,
  leaveMeeting,
  listParticipants,
  type SafeChatMessageDto,
  type SafeMeetingDto,
  type SafeParticipantDto,
} from "../../lib/apiClient.ts";
import { getSocketBaseUrl } from "../../lib/config.ts";
import {
  acquireLocalMedia,
  acquireLocalMediaWithFallback,
  stopMediaStream,
  type FriendlyMediaError,
} from "../../lib/media.ts";
import {
  clearRoomStorage,
  consumeJoinLaunch,
  loadHostDraft,
  loadMediaPrefs,
  loadParticipantSession,
  saveMediaPrefs,
  type MeetingRole,
} from "../../lib/sessionStore.ts";
import { PeerConnectionManager } from "../../lib/webrtc.ts";
import {
  CameraIcon,
  CameraOffIcon,
  CheckIcon,
  CopyIcon,
  MessageIcon,
  MicIcon,
  MicOffIcon,
  PhoneOffIcon,
} from "../ui/Icons.tsx";
import { ChatPanel } from "./ChatPanel.tsx";
import { VideoTile } from "./VideoTile.tsx";

export interface MeetingRoomClientProps {
  roomId: string;
}

interface RemotePeerInfo {
  participantId: string;
  displayName: string;
  role: MeetingRole;
  status: string;
  audioEnabled: boolean;
  videoEnabled: boolean;
}

export function MeetingRoomClient({ roomId }: MeetingRoomClientProps) {
  const router = useRouter();

  const [meeting, setMeeting] = useState<SafeMeetingDto | null>(null);
  const [selfInfo, setSelfInfo] = useState<{
    participantId: string;
    displayName: string;
    role: MeetingRole;
  } | null>(null);
  const [remotePeer, setRemotePeer] = useState<RemotePeerInfo | null>(null);

  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [videoEnabled, setVideoEnabled] = useState(true);

  const [socketState, setSocketState] = useState<
    "connecting" | "connected" | "reconnecting" | "error"
  >("connecting");
  const [rtcState, setRtcState] = useState<RTCPeerConnectionState>("new");
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [mediaNotice, setMediaNotice] = useState<FriendlyMediaError | null>(null);

  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [exiting, setExiting] = useState(false);

  const [chatOpen, setChatOpen] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);
  const [messages, setMessages] = useState<SafeChatMessageDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [participantHistory, setParticipantHistory] = useState<
    SafeParticipantDto[]
  >([]);
  const chatOpenRef = useRef(true);

  const socketRef = useRef<Socket | null>(null);
  const pcManagerRef = useRef<PeerConnectionManager | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const iceServersRef = useRef<RTCIceServer[]>([]);
  const selfRef = useRef<{
    participantId: string;
    displayName: string;
    role: MeetingRole;
    participantSessionToken: string;
  } | null>(null);
  const audioEnabledRef = useRef(true);
  const videoEnabledRef = useRef(true);
  const iceRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cleanedUpRef = useRef(false);

  const clearTimers = useCallback(() => {
    if (iceRecoveryTimerRef.current) {
      clearTimeout(iceRecoveryTimerRef.current);
      iceRecoveryTimerRef.current = null;
    }
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const disposePeerConnection = useCallback(() => {
    if (iceRecoveryTimerRef.current) {
      clearTimeout(iceRecoveryTimerRef.current);
      iceRecoveryTimerRef.current = null;
    }
    pcManagerRef.current?.dispose();
    pcManagerRef.current = null;
    setRemoteStream(null);
    setRtcState("closed");
  }, []);

  const cleanupResources = useCallback(() => {
    if (cleanedUpRef.current) {
      return;
    }
    cleanedUpRef.current = true;
    clearTimers();

    pcManagerRef.current?.dispose();
    pcManagerRef.current = null;

    stopMediaStream(localStreamRef.current);
    localStreamRef.current = null;
    setLocalStream(null);
    setRemoteStream(null);

    const socket = socketRef.current;
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    }
  }, [clearTimers]);

  const appendUniqueMessages = useCallback(
    (incoming: SafeChatMessageDto[], prepend = false) => {
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.messageId));
        const fresh = incoming.filter((m) => !seen.has(m.messageId));
        if (fresh.length === 0) {
          return prev;
        }
        const merged = prepend ? [...fresh, ...prev] : [...prev, ...fresh];
        merged.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return merged;
      });
    },
    [],
  );

  const refreshHistoryAndRoster = useCallback(
    async (sessionToken: string) => {
      try {
        const [historyRes, rosterRes] = await Promise.all([
          getChatHistory(roomId, sessionToken, { limit: 50 }),
          listParticipants(roomId, sessionToken),
        ]);
        appendUniqueMessages(historyRes.messages);
        setNextCursor(historyRes.nextCursor);
        setParticipantHistory(rosterRes.participants);
      } catch {
        // Non-fatal; subsequent socket events or retries recover cleanly.
      } finally {
        setLoadingHistory(false);
      }
    },
    [roomId, appendUniqueMessages],
  );

  const emitMediaState = useCallback(
    (audio: boolean, video: boolean) => {
      const socket = socketRef.current;
      if (socket?.connected) {
        socket.emit("participant:state", {
          roomId,
          audioEnabled: audio,
          videoEnabled: video,
        });
      }
    },
    [roomId],
  );

  const ensurePeerConnection = useCallback(
    (peerId: string): PeerConnectionManager | null => {
      const self = selfRef.current;
      const socket = socketRef.current;
      if (!self || !socket) {
        return null;
      }

      if (pcManagerRef.current?.getPeerId() === peerId) {
        return pcManagerRef.current;
      }

      pcManagerRef.current?.dispose();
      setRemoteStream(null);

      const manager = new PeerConnectionManager({
        iceServers: iceServersRef.current,
        selfRole: self.role,
        selfParticipantId: self.participantId,
        targetParticipantId: peerId,
        callbacks: {
          onSendOffer: (targetParticipantId, negotiationId, description) => {
            socket.emit("webrtc:offer", {
              roomId,
              targetParticipantId,
              negotiationId,
              description,
            });
          },
          onSendAnswer: (targetParticipantId, negotiationId, description) => {
            socket.emit("webrtc:answer", {
              roomId,
              targetParticipantId,
              negotiationId,
              description,
            });
          },
          onSendIceCandidate: (targetParticipantId, candidate) => {
            socket.emit("webrtc:ice-candidate", {
              roomId,
              targetParticipantId,
              candidate: {
                candidate: candidate.candidate ?? "",
                sdpMid: candidate.sdpMid ?? null,
                sdpMLineIndex: candidate.sdpMLineIndex ?? null,
                usernameFragment: candidate.usernameFragment ?? null,
              },
            });
          },
          onRemoteStream: (stream) => {
            setRemoteStream(stream);
          },
          onConnectionStateChange: (state) => {
            setRtcState(state);
            if (state === "connected") {
              if (iceRecoveryTimerRef.current) {
                clearTimeout(iceRecoveryTimerRef.current);
                iceRecoveryTimerRef.current = null;
              }
              setBannerError(null);
            } else if (state === "disconnected") {
              if (!iceRecoveryTimerRef.current) {
                iceRecoveryTimerRef.current = setTimeout(() => {
                  iceRecoveryTimerRef.current = null;
                  void pcManagerRef.current?.restartIce();
                }, 4000);
              }
            } else if (state === "failed") {
              setBannerError(
                "Peer media connection failed. Attempting ICE recovery...",
              );
              void pcManagerRef.current?.restartIce();
            }
          },
          onIceConnectionStateChange: () => {
            // Tracked alongside connectionState for diagnostics.
          },
        },
      });

      pcManagerRef.current = manager;
      manager.attachLocalStream(localStreamRef.current);
      setRtcState(manager.getConnectionState());
      return manager;
    },
    [roomId],
  );

  useEffect(() => {
    cleanedUpRef.current = false;
    let active = true;

    const session = loadParticipantSession(roomId);
    if (!session) {
      router.replace(`/meeting/${encodeURIComponent(roomId)}/join`);
      return;
    }

    selfRef.current = {
      participantId: session.participantId,
      displayName: session.displayName,
      role: session.role,
      participantSessionToken: session.participantSessionToken,
    };
    setSelfInfo({
      participantId: session.participantId,
      displayName: session.displayName,
      role: session.role,
    });

    const hostDraft = loadHostDraft(roomId);
    if (hostDraft?.inviteUrl) {
      setInviteUrl(hostDraft.inviteUrl);
    }

    const prefs = loadMediaPrefs(roomId);
    audioEnabledRef.current = prefs.audioEnabled;
    videoEnabledRef.current = prefs.videoEnabled;
    setAudioEnabled(prefs.audioEnabled);
    setVideoEnabled(prefs.videoEnabled);

    const handlePageHide = () => {
      cleanupResources();
    };
    window.addEventListener("pagehide", handlePageHide);

    void (async () => {
      try {
        const meta = await getMeetingMetadata(roomId);
        if (!active) return;
        setMeeting(meta.meeting);
        if (meta.meeting.status === "ENDED") {
          cleanupResources();
          clearRoomStorage(roomId);
          router.replace(`/meeting/${encodeURIComponent(roomId)}/ended?reason=ended`);
          return;
        }
        if (meta.meeting.status === "EXPIRED") {
          cleanupResources();
          clearRoomStorage(roomId);
          router.replace(
            `/meeting/${encodeURIComponent(roomId)}/ended?reason=expired`,
          );
          return;
        }
      } catch {
        // Continue with launch/reconnect check if metadata temporarily failed.
      }

      let launch = consumeJoinLaunch(roomId);
      if (!launch) {
        try {
          const refreshed = await joinMeeting(roomId, {
            mode: "reconnect",
            participantSessionToken: session.participantSessionToken,
          });
          if (!active) return;
          launch = {
            socketToken: refreshed.socketToken,
            iceServers: refreshed.iceServers,
          };
        } catch (err) {
          if (!active) return;
          if (err instanceof ApiClientError && err.status === 410) {
            clearRoomStorage(roomId);
            router.replace(
              `/meeting/${encodeURIComponent(roomId)}/ended?reason=ended`,
            );
            return;
          }
          clearRoomStorage(roomId);
          router.replace(`/meeting/${encodeURIComponent(roomId)}/join`);
          return;
        }
      }

      iceServersRef.current = launch.iceServers;

      const mediaResult = await acquireLocalMediaWithFallback({
        audio: prefs.audioEnabled,
        video: prefs.videoEnabled,
        audioDeviceId: prefs.audioDeviceId,
        videoDeviceId: prefs.videoDeviceId,
        noiseSuppression: prefs.noiseSuppression,
      });
      if (!active) {
        stopMediaStream(mediaResult.stream);
        return;
      }

      audioEnabledRef.current = mediaResult.audioEnabled;
      videoEnabledRef.current = mediaResult.videoEnabled;
      setAudioEnabled(mediaResult.audioEnabled);
      setVideoEnabled(mediaResult.videoEnabled);

      if (mediaResult.stream) {
        for (const track of mediaResult.stream.getTracks()) {
          track.onended = () => {
            if (!active || cleanedUpRef.current) return;
            if (track.kind === "audio") {
              audioEnabledRef.current = false;
              setAudioEnabled(false);
            } else if (track.kind === "video") {
              videoEnabledRef.current = false;
              setVideoEnabled(false);
            }
            emitMediaState(audioEnabledRef.current, videoEnabledRef.current);
          };
        }
        localStreamRef.current = mediaResult.stream;
        setLocalStream(mediaResult.stream);
      }
      if (mediaResult.error) {
        setMediaNotice(mediaResult.error);
      }

      const socket = io(getSocketBaseUrl(), {
        auth: { token: launch.socketToken },
        transports: ["websocket", "polling"],
        reconnection: true,
        reconnectionAttempts: 8,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 8000,
      });
      socketRef.current = socket;

      socket.on("connect", () => {
        if (!active) return;
        setSocketState("connected");
        setBannerError(null);
        socket.emit("room:join", { roomId });
      });

      socket.on("disconnect", () => {
        if (!active || cleanedUpRef.current) return;
        setSocketState("reconnecting");
      });

      socket.io.on("reconnect_failed", () => {
        if (!active || cleanedUpRef.current) return;
        setSocketState("error");
        setBannerError(
          "Signaling server unreachable after multiple attempts. Retry connection or leave.",
        );
      });

      socket.on("connect_error", (err: Error) => {
        if (!active || cleanedUpRef.current) return;
        if (err.message === "MEETING_UNAVAILABLE") {
          cleanupResources();
          clearRoomStorage(roomId);
          router.replace(
            `/meeting/${encodeURIComponent(roomId)}/ended?reason=ended`,
          );
          return;
        }
        if (err.message === "UNAUTHORIZED" || err.message === "RECONNECT_EXPIRED") {
          // Attempt one REST reconnect refresh to rotate socketToken.
          void joinMeeting(roomId, {
            mode: "reconnect",
            participantSessionToken: session.participantSessionToken,
          })
            .then((refreshed) => {
              if (!active || cleanedUpRef.current) return;
              iceServersRef.current = refreshed.iceServers;
              socket.auth = { token: refreshed.socketToken };
              socket.connect();
            })
            .catch(() => {
              if (!active) return;
              setSocketState("error");
              setBannerError(
                "Signaling session expired. Please rejoin the meeting.",
              );
            });
          return;
        }
        setSocketState("reconnecting");
      });

      socket.on(
        "room:joined",
        (payload: {
          participants: Array<
            SafeParticipantDto & {
              media?: { audioEnabled: boolean; videoEnabled: boolean };
            }
          >;
        }) => {
          if (!active) return;
          emitMediaState(audioEnabledRef.current, videoEnabledRef.current);
          void refreshHistoryAndRoster(session.participantSessionToken);
          const other = payload.participants.find(
            (p) => p.participantId !== session.participantId,
          );
          if (other) {
            setRemotePeer({
              participantId: other.participantId,
              displayName: other.displayName,
              role: other.role,
              status: other.status,
              audioEnabled: other.media?.audioEnabled ?? true,
              videoEnabled: other.media?.videoEnabled ?? true,
            });
            ensurePeerConnection(other.participantId);
          }
        },
      );

      socket.on(
        "participant:joined",
        (payload: {
          participant: SafeParticipantDto & {
            media?: { audioEnabled: boolean; videoEnabled: boolean };
          };
        }) => {
          if (!active) return;
          const peer = payload.participant;
          if (peer.participantId === session.participantId) return;
          setRemotePeer({
            participantId: peer.participantId,
            displayName: peer.displayName,
            role: peer.role,
            status: peer.status,
            audioEnabled: peer.media?.audioEnabled ?? true,
            videoEnabled: peer.media?.videoEnabled ?? true,
          });
          ensurePeerConnection(peer.participantId);
          void refreshHistoryAndRoster(session.participantSessionToken);
        },
      );

      socket.on(
        "participant:state",
        (payload: {
          participantId: string;
          audioEnabled: boolean;
          videoEnabled: boolean;
        }) => {
          if (!active) return;
          setRemotePeer((prev) =>
            prev && prev.participantId === payload.participantId
              ? {
                  ...prev,
                  audioEnabled: payload.audioEnabled,
                  videoEnabled: payload.videoEnabled,
                }
              : prev,
          );
        },
      );

      socket.on(
        "webrtc:offer",
        (payload: {
          fromParticipantId: string;
          description: { type: "offer"; sdp: string };
        }) => {
          if (!active) return;
          const mgr = ensurePeerConnection(payload.fromParticipantId);
          void mgr?.handleRemoteDescription(payload.description);
        },
      );

      socket.on(
        "webrtc:answer",
        (payload: {
          fromParticipantId: string;
          description: { type: "answer"; sdp: string };
        }) => {
          if (!active) return;
          const mgr = ensurePeerConnection(payload.fromParticipantId);
          void mgr?.handleRemoteDescription(payload.description);
        },
      );

      socket.on(
        "webrtc:ice-candidate",
        (payload: {
          fromParticipantId: string;
          candidate: RTCIceCandidateInit;
        }) => {
          if (!active) return;
          const mgr =
            pcManagerRef.current?.getPeerId() === payload.fromParticipantId
              ? pcManagerRef.current
              : ensurePeerConnection(payload.fromParticipantId);
          void mgr?.handleRemoteIceCandidate(payload.candidate);
        },
      );

      socket.on(
        "participant:reconnecting",
        (payload: { participantId: string }) => {
          if (!active) return;
          setRemotePeer((prev) =>
            prev && prev.participantId === payload.participantId
              ? { ...prev, status: "RECONNECTING" }
              : prev,
          );
        },
      );

      socket.on("participant:left", (payload: { participantId: string }) => {
        if (!active) return;
        setRemotePeer((prev) =>
          prev?.participantId === payload.participantId ? null : prev,
        );
        disposePeerConnection();
        void refreshHistoryAndRoster(session.participantSessionToken);
      });

      socket.on("chat:new", (payload: { message: SafeChatMessageDto }) => {
        if (!active || !payload?.message) return;
        appendUniqueMessages([payload.message]);
        if (
          !chatOpenRef.current &&
          payload.message.senderParticipantId !== session.participantId
        ) {
          setUnreadCount((count) => count + 1);
        }
      });

      socket.on("meeting:ended", () => {
        if (!active) return;
        cleanupResources();
        clearRoomStorage(roomId);
        router.replace(
          `/meeting/${encodeURIComponent(roomId)}/ended?reason=ended`,
        );
      });

      socket.on("server:error", (payload: { message?: string }) => {
        if (!active || !payload?.message) return;
        setBannerError(payload.message);
      });
    })();

    return () => {
      active = false;
      window.removeEventListener("pagehide", handlePageHide);
      cleanupResources();
    };
  }, [
    roomId,
    router,
    cleanupResources,
    disposePeerConnection,
    emitMediaState,
    ensurePeerConnection,
    appendUniqueMessages,
    refreshHistoryAndRoster,
  ]);

  const updateSavedMediaPrefs = useCallback(
    (audio: boolean, video: boolean) => {
      const prev = loadMediaPrefs(roomId);
      saveMediaPrefs(roomId, {
        ...prev,
        audioEnabled: audio,
        videoEnabled: video,
      });
    },
    [roomId],
  );

  async function handleToggleMic() {
    const next = !audioEnabled;
    const stream = localStreamRef.current;
    const existingTrack = stream?.getAudioTracks()[0];

    if (existingTrack) {
      existingTrack.enabled = next;
      audioEnabledRef.current = next;
      setAudioEnabled(next);
      updateSavedMediaPrefs(next, videoEnabled);
      emitMediaState(next, videoEnabled);
      return;
    }

    if (next) {
      const prefs = loadMediaPrefs(roomId);
      const acquired = await acquireLocalMedia({
        audio: true,
        video: false,
        audioDeviceId: prefs.audioDeviceId,
        noiseSuppression: prefs.noiseSuppression,
      });
      if (acquired.stream) {
        const targetStream = stream ?? new MediaStream();
        for (const t of acquired.stream.getAudioTracks()) {
          targetStream.addTrack(t);
        }
        localStreamRef.current = targetStream;
        setLocalStream(targetStream);
        pcManagerRef.current?.attachLocalStream(targetStream);
        audioEnabledRef.current = true;
        setAudioEnabled(true);
        setMediaNotice(null);
        updateSavedMediaPrefs(true, videoEnabled);
        emitMediaState(true, videoEnabled);
      } else if (acquired.error) {
        setMediaNotice(acquired.error);
      }
    }
  }

  async function handleToggleCamera() {
    const next = !videoEnabled;
    const stream = localStreamRef.current;
    const existingTrack = stream?.getVideoTracks()[0];

    if (existingTrack) {
      existingTrack.enabled = next;
      videoEnabledRef.current = next;
      setVideoEnabled(next);
      updateSavedMediaPrefs(audioEnabled, next);
      emitMediaState(audioEnabled, next);
      return;
    }

    if (next) {
      const prefs = loadMediaPrefs(roomId);
      const acquired = await acquireLocalMedia({
        audio: false,
        video: true,
        videoDeviceId: prefs.videoDeviceId,
      });
      if (acquired.stream) {
        const targetStream = stream ?? new MediaStream();
        for (const t of acquired.stream.getVideoTracks()) {
          targetStream.addTrack(t);
        }
        localStreamRef.current = targetStream;
        setLocalStream(targetStream);
        pcManagerRef.current?.attachLocalStream(targetStream);
        videoEnabledRef.current = true;
        setVideoEnabled(true);
        setMediaNotice(null);
        updateSavedMediaPrefs(audioEnabled, true);
        emitMediaState(audioEnabled, true);
      } else if (acquired.error) {
        setMediaNotice(acquired.error);
      }
    }
  }

  async function handleLeave() {
    if (exiting) return;
    setExiting(true);
    const token = selfRef.current?.participantSessionToken;
    cleanupResources();
    if (token) {
      try {
        await leaveMeeting(roomId, token);
      } catch {
        // Proceed cleanly to ended page even if network drops during leave.
      }
    }
    clearRoomStorage(roomId);
    router.replace(`/meeting/${encodeURIComponent(roomId)}/ended?reason=left`);
  }

  async function handleEndMeeting() {
    if (exiting || selfInfo?.role !== "HOST") return;
    setExiting(true);
    const token = selfRef.current?.participantSessionToken;
    try {
      if (token) {
        await endMeeting(roomId, token);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setBannerError(err.message);
        setExiting(false);
        return;
      }
    }
    cleanupResources();
    clearRoomStorage(roomId);
    router.replace(`/meeting/${encodeURIComponent(roomId)}/ended?reason=ended`);
  }

  async function handleCopyInvite() {
    if (!inviteUrl || typeof navigator === "undefined") return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedInvite(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedInvite(false), 2500);
    } catch {
      // Ignore clipboard rejection.
    }
  }

  async function handleLoadEarlier() {
    const token = selfRef.current?.participantSessionToken;
    if (!token || !nextCursor || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const res = await getChatHistory(roomId, token, {
        before: nextCursor,
        limit: 50,
      });
      appendUniqueMessages(res.messages, true);
      setNextCursor(res.nextCursor);
    } catch {
      // Ignore temporary fetch failure so user can click Load earlier again.
    } finally {
      setLoadingEarlier(false);
    }
  }

  function handleToggleChat() {
    const next = !chatOpen;
    chatOpenRef.current = next;
    setChatOpen(next);
    if (next) {
      setUnreadCount(0);
    }
  }

  const connectionBadge =
    socketState === "reconnecting"
      ? "Signaling reconnecting…"
      : socketState === "error"
        ? "Signaling disconnected"
        : rtcState === "connected"
          ? "Live P2P call"
          : rtcState === "connecting"
            ? "Connecting peer…"
            : rtcState === "disconnected"
              ? "Reconnecting media…"
              : rtcState === "failed"
                ? "Media connection failed"
                : remotePeer
                  ? "Negotiating…"
                  : "Waiting for guest";

  const isLive = rtcState === "connected" && socketState === "connected";
  const hasIssue =
    socketState === "error" ||
    socketState === "reconnecting" ||
    rtcState === "disconnected" ||
    rtcState === "failed";

  return (
    <main className="flex min-h-screen flex-col bg-[#0b0b0c] text-zinc-100">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0b0b0c]/85 px-5 py-3.5 backdrop-blur-md sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-white">
              {meeting?.title ?? "One-to-One Meeting"}
            </h1>
            <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-zinc-400">
              <span>Room {roomId.slice(0, 8)}…</span>
              <span className="text-zinc-600">·</span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isLive
                      ? "bg-emerald-400"
                      : hasIssue
                        ? "animate-pulse bg-amber-400"
                        : "animate-pulse bg-zinc-400"
                  }`}
                />
                {connectionBadge}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {selfInfo?.role === "HOST" && inviteUrl ? (
            <button
              type="button"
              onClick={() => void handleCopyInvite()}
              className="cal-transition inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#141416] px-3 py-1.5 text-[12px] font-medium text-zinc-200 hover:border-white/[0.16] hover:bg-[#1c1c1f] active:scale-[0.97]"
            >
              {copiedInvite ? (
                <>
                  <CheckIcon className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Invite copied</span>
                </>
              ) : (
                <>
                  <CopyIcon className="h-3.5 w-3.5 text-zinc-400" />
                  <span>Copy invite</span>
                </>
              )}
            </button>
          ) : null}
          <button
            type="button"
            onClick={handleToggleChat}
            className={`cal-transition inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium active:scale-[0.97] ${
              chatOpen
                ? "border-white/20 bg-white text-zinc-950 hover:bg-zinc-200"
                : "border-white/[0.08] bg-[#141416] text-zinc-200 hover:border-white/[0.16] hover:bg-[#1c1c1f]"
            }`}
          >
            <MessageIcon className="h-3.5 w-3.5" />
            <span>
              {chatOpen
                ? "Chat"
                : unreadCount > 0
                  ? `Chat (${unreadCount})`
                  : "Chat"}
            </span>
          </button>
        </div>
      </header>

      {bannerError ? (
        <div
          role="alert"
          className="cal-fade-enter flex flex-wrap items-center justify-between gap-3 border-b border-rose-500/25 bg-rose-500/10 px-6 py-2.5 text-xs text-rose-200"
        >
          <span>{bannerError}</span>
          <div className="flex items-center gap-2">
            {socketState === "error" ? (
              <button
                type="button"
                onClick={() => {
                  setBannerError(null);
                  setSocketState("connecting");
                  socketRef.current?.connect();
                }}
                className="cal-transition rounded-md border border-rose-400/40 bg-rose-500/20 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500/30"
              >
                Retry signaling
              </button>
            ) : null}
            {rtcState === "failed" || rtcState === "disconnected" ? (
              <button
                type="button"
                onClick={() => {
                  void pcManagerRef.current?.restartIce();
                }}
                className="cal-transition rounded-md border border-rose-400/40 bg-rose-500/20 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500/30"
              >
                Reconnect media
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {mediaNotice ? (
        <div
          role="status"
          className="cal-fade-enter border-b border-amber-500/25 bg-amber-500/10 px-6 py-2.5 text-xs text-amber-100"
        >
          <span className="font-medium">{mediaNotice.title}:</span>{" "}
          {mediaNotice.message}
        </div>
      ) : null}

      <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-5 px-5 py-5 sm:px-6 lg:flex-row">
        <section className="grid flex-1 grid-cols-1 items-center gap-4 md:grid-cols-2">
          <VideoTile
            displayName={selfInfo?.displayName ?? "You"}
            roleLabel={selfInfo?.role ?? "HOST"}
            stream={localStream}
            muted
            mirror
            isSelf
            audioEnabled={audioEnabled}
            videoEnabled={videoEnabled}
          />

          {remotePeer ? (
            <VideoTile
              displayName={remotePeer.displayName}
              roleLabel={remotePeer.role}
              stream={remoteStream}
              audioEnabled={remotePeer.audioEnabled}
              videoEnabled={remotePeer.videoEnabled}
              statusBadge={
                remotePeer.status === "RECONNECTING"
                  ? "Reconnecting…"
                  : rtcState === "connecting"
                    ? "Connecting…"
                    : undefined
              }
            />
          ) : (
            <VideoTile
              displayName="Waiting for participant"
              roleLabel="GUEST"
              stream={null}
              audioEnabled={false}
              videoEnabled={false}
              isWaiting
              emptyPlaceholderTitle="Waiting for the other participant"
              emptyPlaceholderBody={
                selfInfo?.role === "HOST"
                  ? "Share the invitation link to start your 1:1 call."
                  : "Connecting you to the host…"
              }
            />
          )}
        </section>

        {chatOpen && selfRef.current ? (
          <ChatPanel
            roomId={roomId}
            sessionToken={selfRef.current.participantSessionToken}
            selfParticipantId={selfRef.current.participantId}
            messages={messages}
            participants={participantHistory}
            nextCursor={nextCursor}
            loadingHistory={loadingHistory}
            loadingEarlier={loadingEarlier}
            onLoadEarlier={() => void handleLoadEarlier()}
            onMessageSent={(msg) => appendUniqueMessages([msg])}
            onClose={() => {
              chatOpenRef.current = false;
              setChatOpen(false);
            }}
          />
        ) : null}
      </div>

      <footer className="sticky bottom-0 z-10 flex justify-center px-4 pb-5 pt-2">
        <div className="cal-card-enter inline-flex flex-wrap items-center justify-center gap-2.5 rounded-2xl border border-white/[0.08] bg-[#141416]/90 px-3.5 py-2.5 shadow-[0_18px_50px_rgba(0,0,0,0.65)] backdrop-blur-xl">
          <button
            type="button"
            onClick={() => void handleToggleMic()}
            disabled={exiting}
            aria-label={audioEnabled ? "Mute microphone" : "Unmute microphone"}
            className={`cal-transition inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-[12.5px] font-medium active:scale-[0.96] disabled:opacity-60 ${
              audioEnabled
                ? "border-white/[0.08] bg-[#222225] text-zinc-100 hover:border-white/[0.15] hover:bg-[#2a2a2e]"
                : "border-rose-500/30 bg-rose-500/15 text-rose-300 hover:bg-rose-500/20"
            }`}
          >
            {audioEnabled ? (
              <MicIcon className="h-4 w-4" />
            ) : (
              <MicOffIcon className="h-4 w-4" />
            )}
            <span>{audioEnabled ? "Mic" : "Muted"}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleToggleCamera()}
            disabled={exiting}
            aria-label={videoEnabled ? "Turn camera off" : "Turn camera on"}
            className={`cal-transition inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-[12.5px] font-medium active:scale-[0.96] disabled:opacity-60 ${
              videoEnabled
                ? "border-white/[0.08] bg-[#222225] text-zinc-100 hover:border-white/[0.15] hover:bg-[#2a2a2e]"
                : "border-rose-500/30 bg-rose-500/15 text-rose-300 hover:bg-rose-500/20"
            }`}
          >
            {videoEnabled ? (
              <CameraIcon className="h-4 w-4" />
            ) : (
              <CameraOffIcon className="h-4 w-4" />
            )}
            <span>{videoEnabled ? "Cam" : "Cam off"}</span>
          </button>

          <div className="mx-0.5 h-5 w-px bg-white/[0.08]" aria-hidden="true" />

          <button
            type="button"
            onClick={() => void handleLeave()}
            disabled={exiting}
            className="cal-transition inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#1e1e22] px-3.5 py-2 text-[12.5px] font-medium text-zinc-100 hover:border-white/[0.16] hover:bg-[#28282d] active:scale-[0.96] disabled:opacity-60"
          >
            <PhoneOffIcon className="h-4 w-4 text-zinc-400" />
            <span>Leave</span>
          </button>

          {selfInfo?.role === "HOST" ? (
            <button
              type="button"
              onClick={() => void handleEndMeeting()}
              disabled={exiting}
              className="cal-transition rounded-xl bg-rose-600 px-3.5 py-2 text-[12.5px] font-semibold text-white hover:bg-rose-500 active:scale-[0.96] disabled:opacity-60"
            >
              End meeting
            </button>
          ) : null}
        </div>
      </footer>
    </main>
  );
}
