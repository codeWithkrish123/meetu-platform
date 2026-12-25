"use client";

import { useEffect, useState } from "react";

export interface AudioLevelBadgeProps {
  stream: MediaStream | null;
  enabled: boolean;
}

const IDLE_BARS: [number, number, number] = [0.28, 0.48, 0.28];

export function AudioLevelBadge({ stream, enabled }: AudioLevelBadgeProps) {
  const [bars, setBars] = useState<[number, number, number]>(IDLE_BARS);

  useEffect(() => {
    const audioTrack = stream?.getAudioTracks()[0];
    if (
      !enabled ||
      !stream ||
      !audioTrack ||
      audioTrack.readyState !== "live" ||
      typeof window === "undefined"
    ) {
      setBars(IDLE_BARS);
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) {
      return;
    }

    let ctx: AudioContext | null = null;
    let rafId = 0;
    let cancelled = false;

    try {
      ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);

      const tick = () => {
        if (cancelled) return;
        analyser.getByteFrequencyData(data);

        let sum = 0;
        const bins = Math.min(12, data.length);
        for (let i = 0; i < bins; i++) {
          sum += data[i] ?? 0;
        }
        const avg = bins > 0 ? sum / bins / 255 : 0;
        const boosted = Math.min(1, avg * 2.4);

        const side = Math.max(0.24, Math.min(0.9, 0.24 + boosted * 0.62));
        const center = Math.max(0.38, Math.min(1, 0.38 + boosted * 0.72));
        setBars([side, center, side * 0.92]);

        rafId = window.requestAnimationFrame(tick);
      };

      rafId = window.requestAnimationFrame(tick);
    } catch {
      setBars(IDLE_BARS);
    }

    return () => {
      cancelled = true;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      if (ctx) {
        void ctx.close().catch(() => {
          // Ignore close errors if context was already closed.
        });
      }
    };
  }, [stream, enabled]);

  return (
    <span
      title={enabled ? "Microphone active" : "Microphone muted"}
      aria-hidden="true"
      className={`cal-transition inline-flex h-5 w-5 items-center justify-center gap-[2px] rounded-full ${
        enabled
          ? "bg-[#3b2fdb] text-white shadow-[0_0_12px_rgba(59,47,219,0.45)]"
          : "bg-zinc-800 text-zinc-500"
      }`}
    >
      {bars.map((height, idx) => (
        <span
          key={idx}
          className="w-[2px] rounded-full bg-current transition-[height] duration-75"
          style={{
            height: `${Math.round((enabled ? height : 0.25) * 11)}px`,
          }}
        />
      ))}
    </span>
  );
}
