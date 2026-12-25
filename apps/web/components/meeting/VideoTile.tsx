"use client";

import { useEffect, useRef } from "react";
import { MicOffIcon } from "../ui/Icons.tsx";

export interface VideoTileProps {
  displayName: string;
  roleLabel: string;
  stream: MediaStream | null;
  muted?: boolean;
  mirror?: boolean;
  audioEnabled: boolean;
  videoEnabled: boolean;
  statusBadge?: string;
  emptyPlaceholderTitle?: string;
  emptyPlaceholderBody?: string;
  isWaiting?: boolean;
  isSelf?: boolean;
  compactOverlay?: boolean;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return "?";
  }
  const first = parts[0]?.[0] ?? "";
  const second = parts.length > 1 ? (parts[1]?.[0] ?? "") : "";
  return `${first}${second}`.toUpperCase();
}

export function VideoTile({
  displayName,
  roleLabel,
  stream,
  muted = false,
  mirror = false,
  audioEnabled,
  videoEnabled,
  statusBadge,
  emptyPlaceholderTitle,
  emptyPlaceholderBody,
  isWaiting = false,
  isSelf = false,
  compactOverlay = false,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hasLiveVideoTrack =
    Boolean(stream) &&
    videoEnabled &&
    stream!.getVideoTracks().some((t) => t.readyState === "live" && t.enabled);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) {
      return;
    }
    if (videoEl.srcObject !== stream) {
      videoEl.srcObject = stream ?? null;
    }
    if (stream) {
      void videoEl.play().catch(() => {
        // Autoplay may wait for user gesture on strict browsers.
      });
    }
    return () => {
      if (videoEl.srcObject === stream) {
        videoEl.srcObject = null;
      }
    };
  }, [stream]);

  return (
    <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-xl border border-white/[0.08] bg-[#1a1a1d] shadow-[0_12px_40px_rgba(0,0,0,0.45)]">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={muted}
        className={`h-full w-full object-cover transition-opacity duration-300 ${
          mirror ? "-scale-x-100" : ""
        } ${hasLiveVideoTrack ? "opacity-100" : "opacity-0"}`}
      />

      {!hasLiveVideoTrack ? (
        <div className="cal-fade-enter absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#17171a] p-6 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full border border-white/[0.08] bg-[#222226] text-base font-medium tracking-tight text-zinc-200">
            {isWaiting ? (
              <span className="inline-flex gap-1">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-zinc-400" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-zinc-400 [animation-delay:180ms]" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-zinc-400 [animation-delay:360ms]" />
              </span>
            ) : (
              getInitials(displayName)
            )}
          </div>
          <div className="space-y-1">
            <p className="text-[13px] font-medium text-zinc-200">
              {emptyPlaceholderTitle ?? displayName}
            </p>
            <p className="max-w-xs text-xs text-zinc-400">
              {emptyPlaceholderBody ??
                (isWaiting
                  ? "Share the invitation link so your guest can join."
                  : "Camera is off")}
            </p>
          </div>
        </div>
      ) : null}

      {statusBadge ? (
        <div className="pointer-events-none absolute right-3 top-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/25 bg-black/60 px-2.5 py-1 text-[11px] font-medium text-amber-200 backdrop-blur-md">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-300" />
            {statusBadge}
          </span>
        </div>
      ) : null}

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-3 py-2.5">
        <div className="inline-flex min-w-0 items-center gap-1.5 rounded-md bg-black/45 px-2 py-1 backdrop-blur-md">
          <span className="truncate text-[12px] font-medium text-white">
            {displayName}
          </span>
          {isSelf ? (
            <span className="shrink-0 text-[12px] font-normal text-white/60">
              (You)
            </span>
          ) : !compactOverlay ? (
            <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-300">
              {roleLabel}
            </span>
          ) : null}
        </div>

        {!isWaiting && !compactOverlay && !audioEnabled ? (
          <span
            title="Microphone muted"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-rose-500/20 text-rose-300 backdrop-blur-md"
          >
            <MicOffIcon className="h-3.5 w-3.5" />
          </span>
        ) : null}
      </div>
    </div>
  );
}
