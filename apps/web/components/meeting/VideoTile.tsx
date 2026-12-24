"use client";

import { useEffect, useRef } from "react";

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
    <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-lg">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={muted}
        className={`h-full w-full object-cover ${mirror ? "-scale-x-100" : ""} ${
          hasLiveVideoTrack ? "opacity-100" : "opacity-0"
        }`}
      />

      {!hasLiveVideoTrack ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-900/95 p-6 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full border border-slate-700 bg-slate-800 text-xl font-semibold text-slate-100">
            {isWaiting ? "…" : getInitials(displayName)}
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-100">
              {emptyPlaceholderTitle ?? displayName}
            </p>
            <p className="text-xs text-slate-400">
              {emptyPlaceholderBody ??
                (isWaiting
                  ? "Share the invitation link so your guest can join."
                  : "Camera is off")}
            </p>
          </div>
        </div>
      ) : null}

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-slate-950/90 via-slate-950/50 to-transparent px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium text-white">
            {displayName}
          </span>
          <span className="rounded bg-slate-800/90 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-slate-300">
            {roleLabel}
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs">
          {statusBadge ? (
            <span className="rounded-full border border-amber-400/30 bg-amber-500/15 px-2.5 py-0.5 font-medium text-amber-200">
              {statusBadge}
            </span>
          ) : null}
          {!isWaiting ? (
            <>
              <span
                className={`rounded-full px-2 py-0.5 font-medium ${
                  audioEnabled
                    ? "bg-emerald-500/15 text-emerald-200"
                    : "bg-rose-500/20 text-rose-200"
                }`}
              >
                {audioEnabled ? "Mic on" : "Muted"}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 font-medium ${
                  videoEnabled
                    ? "bg-emerald-500/15 text-emerald-200"
                    : "bg-slate-800 text-slate-300"
                }`}
              >
                {videoEnabled ? "Cam on" : "Cam off"}
              </span>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
