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
  playTestSound,
  stopMediaStream,
  type FriendlyMediaError,
  type MediaDeviceChoices,
} from "../../lib/media.ts";
import {
  loadHostDraft,
  loadInviteToken,
  loadParticipantSession,
  saveInviteToken,
  saveJoinLaunch,
  saveMediaPrefs,
  saveParticipantSession,
} from "../../lib/sessionStore.ts";
import {
  ArrowLeftIcon,
  CameraIcon,
  CameraOffIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  MicIcon,
  MicOffIcon,
  SpeakerIcon,
  UserIcon,
} from "../ui/Icons.tsx";
import { AudioLevelBadge } from "./AudioLevelBadge.tsx";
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
  const [audioOutputDeviceId, setAudioOutputDeviceId] = useState<string>("");
  const [noiseSuppression, setNoiseSuppression] = useState(true);
  const [testingSound, setTestingSound] = useState(false);

  const [devices, setDevices] = useState<MediaDeviceChoices>({
    audioInputs: [],
    videoInputs: [],
    audioOutputs: [],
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
      noise?: boolean;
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
        noiseSuppression: opts.noise,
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

    void refreshPreview({ audio: true, video: true, noise: true });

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
      noise: noiseSuppression,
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
      noise: noiseSuppression,
    });
  }

  async function handleToggleNoiseSuppression() {
    const next = !noiseSuppression;
    setNoiseSuppression(next);

    const audioTrack = previewStreamRef.current?.getAudioTracks()[0];
    if (audioTrack && typeof audioTrack.applyConstraints === "function") {
      try {
        await audioTrack.applyConstraints({
          noiseSuppression: next,
          echoCancellation: true,
          autoGainControl: true,
        });
      } catch {
        // Fallback to refreshing preview if live constraint update is unsupported.
        if (audioEnabled) {
          await refreshPreview({
            audio: audioEnabled,
            video: videoEnabled,
            audioId: audioDeviceId,
            videoId: videoDeviceId,
            noise: next,
          });
        }
      }
    }
  }

  async function handleTestSound() {
    if (testingSound) return;
    setTestingSound(true);
    try {
      await playTestSound(audioOutputDeviceId || undefined);
    } finally {
      setTestingSound(false);
    }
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
        audioOutputDeviceId: audioOutputDeviceId || undefined,
        noiseSuppression,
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
      <main className="flex min-h-screen items-center justify-center bg-[#0b0b0c] p-6 text-zinc-300">
        <div className="cal-fade-enter flex items-center gap-2.5 rounded-full border border-white/[0.08] bg-[#141416] px-4 py-2 text-xs font-medium text-zinc-300">
          <span className="h-2 w-2 animate-pulse rounded-full bg-white/70" />
          Checking meeting room…
        </div>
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
      <main className="flex min-h-screen items-center justify-center bg-[#0b0b0c] p-6 text-zinc-100">
        <div className="cal-card-enter w-full max-w-md space-y-5 rounded-2xl border border-white/[0.08] bg-[#141416] p-7 text-center shadow-[0_24px_80px_rgba(0,0,0,0.65)]">
          <div className="space-y-2">
            <h1 className="text-lg font-semibold tracking-tight text-white">
              {title}
            </h1>
            <p className="text-sm leading-6 text-zinc-400">{description}</p>
          </div>
          <Link
            href="/"
            className="cal-transition inline-flex items-center justify-center rounded-lg bg-white px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-zinc-200 active:scale-[0.98]"
          >
            Back to home
          </Link>
        </div>
      </main>
    );
  }

  const isHost = Boolean(hostToken);
  const previewName = displayName.trim() || (isHost ? "Host" : "Guest");

  return (
    <main className="relative flex min-h-screen flex-col items-center justify-center bg-[#0b0b0c] px-4 py-8 text-zinc-100">
      <div className="cal-fade-enter mb-4 flex w-full max-w-[464px] items-center justify-between px-1">
        <Link
          href="/"
          className="cal-transition inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-white"
        >
          <ArrowLeftIcon className="h-3.5 w-3.5" />
          Back
        </Link>
        <span className="max-w-[260px] truncate rounded-full border border-white/[0.08] bg-[#141416] px-2.5 py-1 text-[11px] font-medium text-zinc-400">
          {meeting.title}
        </span>
      </div>

      <form
        id="prejoin-form"
        onSubmit={(e) => void handleJoinSubmit(e)}
        className="cal-card-enter w-full max-w-[464px] space-y-5 rounded-2xl border border-white/[0.08] bg-[#141416] p-5 shadow-[0_24px_80px_rgba(0,0,0,0.65)] sm:p-6"
      >
        {/* Top Header Row — matches Dribbble shot */}
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-0.5">
            <h1 className="text-[16px] font-semibold tracking-[-0.015em] text-white">
              Ready to Join?
            </h1>
            <p className="text-[12.5px] text-zinc-400">
              Choose how you&apos;d like to appear on the call
            </p>
          </div>

          <button
            type="submit"
            disabled={joining}
            className="cal-transition shrink-0 rounded-lg bg-white px-4 py-1.5 text-[13px] font-semibold text-zinc-950 shadow-sm hover:bg-zinc-200 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {joining ? "Joining…" : "Join"}
          </button>
        </div>

        {/* 16:9 Live Preview */}
        <VideoTile
          displayName={previewName}
          roleLabel={isHost ? "HOST" : "GUEST"}
          stream={previewStream}
          muted
          mirror
          isSelf
          compactOverlay
          audioEnabled={audioEnabled}
          videoEnabled={videoEnabled}
          emptyPlaceholderBody={
            mediaError
              ? "Device unavailable — you can still join without camera/mic."
              : "Camera preview is off."
          }
        />

        {/* Quick Cam / Mic Icon Toggles + Optional Host Invite Pill */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleToggleVideo()}
                aria-label={videoEnabled ? "Turn camera off" : "Turn camera on"}
                aria-pressed={!videoEnabled}
                className={`cal-transition flex h-10 w-10 items-center justify-center rounded-lg border active:scale-[0.95] ${
                  videoEnabled
                    ? "border-white/[0.08] bg-[#222225] text-zinc-200 hover:border-white/[0.15] hover:bg-[#2a2a2e]"
                    : "border-rose-500/30 bg-rose-500/15 text-rose-300 hover:bg-rose-500/20"
                }`}
              >
                {videoEnabled ? (
                  <CameraIcon className="h-[18px] w-[18px]" />
                ) : (
                  <CameraOffIcon className="h-[18px] w-[18px]" />
                )}
              </button>
              <span className="text-[11px] font-medium text-zinc-400">Cam</span>
            </div>

            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleToggleAudio()}
                aria-label={audioEnabled ? "Mute microphone" : "Unmute microphone"}
                aria-pressed={!audioEnabled}
                className={`cal-transition flex h-10 w-10 items-center justify-center rounded-lg border active:scale-[0.95] ${
                  audioEnabled
                    ? "border-white/[0.08] bg-[#222225] text-zinc-200 hover:border-white/[0.15] hover:bg-[#2a2a2e]"
                    : "border-rose-500/30 bg-rose-500/15 text-rose-300 hover:bg-rose-500/20"
                }`}
              >
                {audioEnabled ? (
                  <MicIcon className="h-[18px] w-[18px]" />
                ) : (
                  <MicOffIcon className="h-[18px] w-[18px]" />
                )}
              </button>
              <span className="text-[11px] font-medium text-zinc-400">Mic</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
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
                    noise: noiseSuppression,
                  });
                }}
                className="cal-transition rounded-lg border border-amber-400/25 bg-amber-500/10 px-2.5 py-1.5 text-[11.5px] font-medium text-amber-200 hover:bg-amber-500/20 active:scale-[0.97]"
              >
                Retry devices
              </button>
            ) : null}

            {isHost && inviteUrl ? (
              <button
                type="button"
                onClick={() => void handleCopyInvite()}
                className="cal-transition inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#1c1c1f] px-3 py-1.5 text-[12px] font-medium text-zinc-200 hover:border-white/[0.16] hover:bg-[#242428] active:scale-[0.97]"
              >
                {copiedInvite ? (
                  <>
                    <CheckIcon className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="text-emerald-300">Copied</span>
                  </>
                ) : (
                  <>
                    <CopyIcon className="h-3.5 w-3.5 text-zinc-400" />
                    <span>Copy invite</span>
                  </>
                )}
              </button>
            ) : null}
          </div>
        </div>

        {/* Media Warning */}
        {mediaError ? (
          <div
            role="status"
            className="cal-fade-enter rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100"
          >
            <p className="font-medium">{mediaError.title}</p>
            <p className="mt-0.5 text-amber-200/80">{mediaError.message}</p>
          </div>
        ) : null}

        {/* Device & Name Controls Stack */}
        <div className="space-y-3.5 pt-0.5">
          {/* Display Name */}
          <div className="space-y-1.5">
            <label
              htmlFor="display-name"
              className="flex items-center justify-between text-[12.5px] font-medium text-zinc-200"
            >
              <span className="inline-flex items-center gap-1.5">
                <UserIcon className="h-3.5 w-3.5 text-zinc-400" />
                Your Name
              </span>
              {isHost ? (
                <span className="text-[11px] font-normal text-zinc-500">
                  Optional
                </span>
              ) : null}
            </label>
            <input
              id="display-name"
              type="text"
              maxLength={60}
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                if (joinError) setJoinError(null);
              }}
              placeholder={isHost ? "Host name (e.g. Alice)" : "Enter your name"}
              className="cal-transition w-full rounded-lg border border-white/[0.08] bg-[#1a1a1d] px-3 py-2 text-[13px] text-zinc-100 placeholder-zinc-500 hover:border-white/[0.14] focus:border-white/25 focus:bg-[#1e1e22] focus:outline-none"
            />
          </div>

          {/* Camera Select */}
          <div className="space-y-1.5">
            <label
              htmlFor="camera-select"
              className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-zinc-200"
            >
              <CameraIcon className="h-3.5 w-3.5 text-zinc-400" />
              Camera
            </label>
            <div className="relative">
              <select
                id="camera-select"
                value={videoDeviceId}
                onChange={(e) => {
                  const next = e.target.value;
                  setVideoDeviceId(next);
                  void refreshPreview({
                    audio: audioEnabled,
                    video: videoEnabled,
                    audioId: audioDeviceId,
                    videoId: next,
                    noise: noiseSuppression,
                  });
                }}
                className="cal-transition w-full appearance-none rounded-lg border border-white/[0.08] bg-[#1a1a1d] py-2 pl-3 pr-9 text-[13px] text-zinc-200 hover:border-white/[0.14] focus:border-white/25 focus:outline-none"
              >
                <option value="">Default camera</option>
                {devices.videoInputs.map((d, idx) => (
                  <option key={d.deviceId || idx} value={d.deviceId}>
                    {d.label || `Camera ${idx + 1}`}
                  </option>
                ))}
              </select>
              <ChevronDownIcon className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            </div>
          </div>

          {/* Microphone Select + Live Audio Level Indicator */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="microphone-select"
                className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-zinc-200"
              >
                <MicIcon className="h-3.5 w-3.5 text-zinc-400" />
                Microphone
              </label>
              <AudioLevelBadge stream={previewStream} enabled={audioEnabled} />
            </div>
            <div className="relative">
              <select
                id="microphone-select"
                value={audioDeviceId}
                onChange={(e) => {
                  const next = e.target.value;
                  setAudioDeviceId(next);
                  void refreshPreview({
                    audio: audioEnabled,
                    video: videoEnabled,
                    audioId: next,
                    videoId: videoDeviceId,
                    noise: noiseSuppression,
                  });
                }}
                className="cal-transition w-full appearance-none rounded-lg border border-white/[0.08] bg-[#1a1a1d] py-2 pl-3 pr-9 text-[13px] text-zinc-200 hover:border-white/[0.14] focus:border-white/25 focus:outline-none"
              >
                <option value="">Default microphone</option>
                {devices.audioInputs.map((d, idx) => (
                  <option key={d.deviceId || idx} value={d.deviceId}>
                    {d.label || `Microphone ${idx + 1}`}
                  </option>
                ))}
              </select>
              <ChevronDownIcon className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            </div>
          </div>

          {/* Speakers Select + Test Sound */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="speakers-select"
                className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-zinc-200"
              >
                <SpeakerIcon className="h-3.5 w-3.5 text-zinc-400" />
                Speakers
              </label>
              <button
                type="button"
                onClick={() => void handleTestSound()}
                disabled={testingSound}
                className="cal-transition text-[12px] font-medium text-zinc-400 hover:text-white disabled:opacity-60"
              >
                {testingSound ? "Playing…" : "Test Sound"}
              </button>
            </div>
            <div className="relative">
              <select
                id="speakers-select"
                value={audioOutputDeviceId}
                onChange={(e) => setAudioOutputDeviceId(e.target.value)}
                className="cal-transition w-full appearance-none rounded-lg border border-white/[0.08] bg-[#1a1a1d] py-2 pl-3 pr-9 text-[13px] text-zinc-200 hover:border-white/[0.14] focus:border-white/25 focus:outline-none"
              >
                <option value="">Default speakers</option>
                {devices.audioOutputs.map((d, idx) => (
                  <option key={d.deviceId || idx} value={d.deviceId}>
                    {d.label || `Speakers ${idx + 1}`}
                  </option>
                ))}
              </select>
              <ChevronDownIcon className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            </div>
          </div>

          {/* Reduce Noise Switch */}
          <div className="flex items-center gap-3 pt-1">
            <span
              id="reduce-noise-label"
              className="text-[12.5px] font-medium text-zinc-200"
            >
              Reduce Noise
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={noiseSuppression}
              aria-labelledby="reduce-noise-label"
              onClick={() => void handleToggleNoiseSuppression()}
              className={`cal-transition relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border p-0.5 ${
                noiseSuppression
                  ? "border-white/20 bg-white"
                  : "border-white/[0.1] bg-[#26262a]"
              }`}
            >
              <span
                className={`cal-transition h-3.5 w-3.5 rounded-full shadow-sm ${
                  noiseSuppression
                    ? "translate-x-4 bg-zinc-950"
                    : "translate-x-0 bg-zinc-400"
                }`}
              />
            </button>
          </div>
        </div>

        {/* Join Error Banner */}
        {joinError ? (
          <div
            role="alert"
            className="cal-fade-enter space-y-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
          >
            <p>{joinError}</p>
            <Link
              href="/"
              className="inline-block font-semibold text-white underline underline-offset-2 hover:text-zinc-200"
            >
              Back to home
            </Link>
          </div>
        ) : null}
      </form>
    </main>
  );
}
