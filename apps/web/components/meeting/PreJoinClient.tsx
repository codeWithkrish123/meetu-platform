"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ApiClientError,
  getMeetingMetadata,
  joinMeeting,
  type SafeMeetingDto,
} from "../../lib/apiClient.ts";
import {
  acquireLocalMediaWithFallback,
  listMediaDevices,
  stopMediaStream,
  type FriendlyMediaError,
  type MediaDeviceChoices,
} from "../../lib/media.ts";
import {
  loadHostDraft,
  loadInviteToken,
  loadParticipantSession,
  saveJoinLaunch,
  saveMediaPrefs,
  saveParticipantSession,
  saveInviteToken,
} from "../../lib/sessionStore.ts";
import { VideoTile } from "./VideoTile.tsx";

export interface PreJoinClientProps {
  roomId: string;
}

export function PreJoinClient({ roomId }: PreJoinClientProps) {
  const router = useRouter();

  const [meeting, setMeeting] = useState<SafeMeetingDto | null>(null);
  const [metaError, setMetaError] = useState<{
    code: string;
    message: string;
  } | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(true);

  const [hostToken, setHostToken] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [existingSessionToken, setExistingSessionToken] = useState<string | null>(
    null,
  );
  const [displayName, setDisplayName] = useState("");

  const [audioEnabled, setAudioEnabled] = useState(true);
  const [videoEnabled, setVideoEnabled] = useState(true);
  const [audioDeviceId, setAudioDeviceId] = useState<string>("");
  const [videoDeviceId, setVideoDeviceId] = useState<string>("");
  const [devices, setDevices] = useState<MediaDeviceChoices>({
    audioInputs: [],
    videoInputs: [],
  });

  const [previewStream, setPreviewStream] = useState<MediaStream | null>(null);
  const previewStreamRef = useRef<MediaStream | null>(null);
  const [mediaError, setMediaError] = useState<FriendlyMediaError | null>(null);

  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const refreshPreview = useCallback(
    async (opts: {
      audio: boolean;
      video: boolean;
      audioId?: string;
      videoId?: string;
    }) => {
      stopMediaStream(previewStreamRef.current);
      previewStreamRef.current = null;
      setPreviewStream(null);
      setMediaError(null);

      if (!opts.audio && !opts.video) {
        return;
      }

      const result = await acquireLocalMediaWithFallback({
        audio: opts.audio,
        video: opts.video,
        audioDeviceId: opts.audioId || undefined,
        videoDeviceId: opts.videoId || undefined,
      });

      setAudioEnabled(result.audioEnabled);
      setVideoEnabled(result.videoEnabled);
      if (result.stream) {
        previewStreamRef.current = result.stream;
        setPreviewStream(result.stream);
        const choiceList = await listMediaDevices();
        setDevices(choiceList);
      }
      if (result.error) {
        setMediaError(result.error);
      }
    },
    [],
  );

  useEffect(() => {
    let active = true;

    // Read ?token= from URL and strip it from browser history immediately.
    if (typeof window !== "undefined") {
      const searchParams = new URLSearchParams(window.location.search);
      const urlToken = searchParams.get("token")?.trim();
      if (urlToken) {
        saveInviteToken(roomId, urlToken);
        setInviteToken(urlToken);
        window.history.replaceState(null, "", window.location.pathname);
      } else {
        setInviteToken(loadInviteToken(roomId));
      }
    }

    const draft = loadHostDraft(roomId);
    if (draft) {
      setHostToken(draft.hostToken);
      setInviteUrl(draft.inviteUrl);
      if (draft.hostDisplayName) {
        setDisplayName(draft.hostDisplayName);
      }
    }

    const existing = loadParticipantSession(roomId);
    if (existing) {
      setExistingSessionToken(existing.participantSessionToken);
      setDisplayName((prev) => prev || existing.displayName);
    }

    void (async () => {
      try {
        const res = await getMeetingMetadata(roomId);
        if (!active) return;
        setMeeting(res.meeting);
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiClientError) {
          setMetaError({ code: err.code, message: err.message });
        } else {
          setMetaError({
            code: "NETWORK_ERROR",
            message: "Unable to load meeting details.",
          });
        }
      } finally {
        if (active) setLoadingMeta(false);
      }
    })();

    void refreshPreview({ audio: true, video: true });

    return () => {
      active = false;
      stopMediaStream(previewStreamRef.current);
      previewStreamRef.current = null;
    };
  }, [roomId, refreshPreview]);

  async function handleToggleAudio() {
    const next = !audioEnabled;
    setAudioEnabled(next);
    await refreshPreview({
      audio: next,
      video: videoEnabled,
      audioId: audioDeviceId,
      videoId: videoDeviceId,
    });
  }

  async function handleToggleVideo() {
    const next = !videoEnabled;
    setVideoEnabled(next);
    await refreshPreview({
      audio: audioEnabled,
      video: next,
      audioId: audioDeviceId,
      videoId: videoDeviceId,
    });
  }

  async function handleCopyInvite() {
    if (!inviteUrl || typeof navigator === "undefined") return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2500);
    } catch {
      // Clipboard fallback ignored if blocked.
    }
  }

  async function handleJoinSubmit(event: FormEvent) {
    event.preventDefault();
    setJoinError(null);

    const trimmedName = displayName.trim();
    if (!hostToken && !existingSessionToken && !trimmedName) {
      setJoinError("Please enter your display name before joining.");
      return;
    }

    setJoining(true);
    try {
      const payload = hostToken
        ? {
            mode: "host" as const,
            hostToken,
            displayName: trimmedName || undefined,
          }
        : existingSessionToken
          ? {
              mode: "reconnect" as const,
              participantSessionToken: existingSessionToken,
            }
          : inviteToken
            ? {
                mode: "guest" as const,
                inviteToken,
                displayName: trimmedName,
              }
            : null;

      if (!payload) {
        setJoinError(
          "This link is missing an invitation or host credential. Return home and paste a valid invite link.",
        );
        setJoining(false);
        return;
      }

      const res = await joinMeeting(roomId, payload);

      saveParticipantSession(roomId, {
        participantId: res.participant.participantId,
        participantSessionToken: res.participantSessionToken,
        displayName: res.participant.displayName,
        role: res.participant.role,
      });
      saveJoinLaunch(roomId, {
        socketToken: res.socketToken,
        iceServers: res.iceServers,
      });
      saveMediaPrefs(roomId, {
        audioEnabled,
        videoEnabled,
        audioDeviceId: audioDeviceId || undefined,
        videoDeviceId: videoDeviceId || undefined,
      });

      stopMediaStream(previewStreamRef.current);
      previewStreamRef.current = null;
      router.push(`/meeting/${encodeURIComponent(roomId)}`);
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === "SESSION_LEFT" || err.code === "RECONNECT_EXPIRED") {
          setExistingSessionToken(null);
        }
        setJoinError(err.message);
      } else {
        setJoinError("Unable to join the meeting right now.");
      }
      setJoining(false);
    }
  }

  if (loadingMeta) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-slate-200">
        <p className="text-sm">Checking meeting room...</p>
      </main>
    );
  }

  if (
    metaError ||
    !meeting ||
    meeting.status === "ENDED" ||
    meeting.status === "EXPIRED"
  ) {
    const title =
      meeting?.status === "ENDED"
        ? "This meeting has ended"
        : meeting?.status === "EXPIRED"
          ? "This invitation has expired"
          : "Meeting unavailable";
    const description =
      metaError?.message ??
      (meeting?.status === "ENDED"
        ? "The host has ended this meeting room."
        : "This room is no longer accepting participants.");

    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-slate-50">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center">
          <h1 className="text-xl font-semibold">{title}</h1>
          <p className="text-sm text-slate-300">{description}</p>
          <Link
            href="/"
            className="inline-block rounded-lg bg-indigo-500 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-400"
          >
            Back to home
          </Link>
        </div>
      </main>
    );
  }

  const isHost = Boolean(hostToken);

  return (
    <main className="min-h-screen bg-slate-950 text-slate-50">
      <div className="mx-auto flex min-h-screen max-w-5xl flex-col justify-center gap-8 px-6 py-10">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-indigo-300">
              Pre-join device check
            </p>
            <h1 className="mt-1 text-2xl font-semibold text-white">
              {meeting.title}
            </h1>
          </div>
          <Link
            href="/"
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </Link>
        </div>

        <div className="grid gap-8 lg:grid-cols-5">
          <div className="space-y-4 lg:col-span-3">
            <VideoTile
              displayName={displayName.trim() || (isHost ? "Host" : "Guest")}
              roleLabel={isHost ? "HOST" : "GUEST"}
              stream={previewStream}
              muted
              mirror
              audioEnabled={audioEnabled}
              videoEnabled={videoEnabled}
              emptyPlaceholderBody={
                mediaError
                  ? "Device unavailable — you can still join without camera/mic."
                  : "Camera preview is off."
              }
            />

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void handleToggleAudio()}
                className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
                  audioEnabled
                    ? "bg-slate-800 text-white hover:bg-slate-700"
                    : "bg-rose-600/80 text-white hover:bg-rose-500"
                }`}
              >
                {audioEnabled ? "Mute mic" : "Unmute mic"}
              </button>
              <button
                type="button"
                onClick={() => void handleToggleVideo()}
                className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
                  videoEnabled
                    ? "bg-slate-800 text-white hover:bg-slate-700"
                    : "bg-rose-600/80 text-white hover:bg-rose-500"
                }`}
              >
                {videoEnabled ? "Turn camera off" : "Turn camera on"}
              </button>
              {mediaError ? (
                <button
                  type="button"
                  onClick={() => {
                    setAudioEnabled(true);
                    setVideoEnabled(true);
                    void refreshPreview({
                      audio: true,
                      video: true,
                      audioId: audioDeviceId,
                      videoId: videoDeviceId,
                    });
                  }}
                  className="rounded-lg border border-amber-400/40 bg-amber-500/10 px-4 py-2 text-sm font-medium text-amber-200 hover:bg-amber-500/20"
                >
                  Retry devices
                </button>
              ) : null}
            </div>

            {mediaError ? (
              <div
                role="status"
                className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100"
              >
                <p className="font-semibold">{mediaError.title}</p>
                <p className="mt-1 text-amber-200/90">{mediaError.message}</p>
              </div>
            ) : null}

            {devices.audioInputs.length > 1 || devices.videoInputs.length > 1 ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {devices.audioInputs.length > 1 ? (
                  <label className="space-y-1 text-xs text-slate-300">
                    <span>Microphone</span>
                    <select
                      value={audioDeviceId}
                      onChange={(e) => {
                        const next = e.target.value;
                        setAudioDeviceId(next);
                        void refreshPreview({
                          audio: audioEnabled,
                          video: videoEnabled,
                          audioId: next,
                          videoId: videoDeviceId,
                        });
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
                    >
                      <option value="">Default microphone</option>
                      {devices.audioInputs.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Microphone ${idx + 1}`}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                {devices.videoInputs.length > 1 ? (
                  <label className="space-y-1 text-xs text-slate-300">
                    <span>Camera</span>
                    <select
                      value={videoDeviceId}
                      onChange={(e) => {
                        const next = e.target.value;
                        setVideoDeviceId(next);
                        void refreshPreview({
                          audio: audioEnabled,
                          video: videoEnabled,
                          audioId: audioDeviceId,
                          videoId: next,
                        });
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
                    >
                      <option value="">Default camera</option>
                      {devices.videoInputs.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Camera ${idx + 1}`}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>
            ) : null}
          </div>

          <form
            onSubmit={(e) => void handleJoinSubmit(e)}
            className="flex flex-col justify-between gap-6 rounded-2xl border border-slate-800 bg-slate-900 p-6 lg:col-span-2"
          >
            <div className="space-y-4">
              <div>
                <h2 className="text-lg font-semibold text-white">
                  Ready to join?
                </h2>
                <p className="mt-1 text-sm text-slate-400">
                  {isHost
                    ? "You are joining as the host."
                    : "Enter your display name to join this 1:1 call."}
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="display-name"
                  className="block text-sm font-medium text-slate-200"
                >
                  Display name {!isHost ? "*" : "(optional)"}
                </label>
                <input
                  id="display-name"
                  type="text"
                  maxLength={60}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder={isHost ? "Alice" : "Bob"}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
                />
              </div>

              {isHost && inviteUrl ? (
                <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
                    Guest invitation link
                  </p>
                  <p className="truncate text-xs text-slate-300">{inviteUrl}</p>
                  <button
                    type="button"
                    onClick={() => void handleCopyInvite()}
                    className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700"
                  >
                    {copiedInvite ? "Copied!" : "Copy invite link"}
                  </button>
                </div>
              ) : null}

              {joinError ? (
                <div
                  role="alert"
                  className="space-y-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-200"
                >
                  <p>{joinError}</p>
                  <Link
                    href="/"
                    className="inline-block text-xs font-semibold text-white underline hover:text-indigo-200"
                  >
                    Back to home
                  </Link>
                </div>
              ) : null}
            </div>

            <button
              type="submit"
              disabled={joining}
              className="w-full rounded-lg bg-indigo-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {joining ? "Joining..." : "Join meeting"}
            </button>
          </form>
        </div>
      </div>
    </main>
  );
}
