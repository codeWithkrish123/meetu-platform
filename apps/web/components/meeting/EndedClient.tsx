"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeftIcon, PhoneOffIcon } from "../ui/Icons.tsx";

export interface EndedClientProps {
  roomId: string;
}

const REASON_COPY: Record<string, { title: string; body: string }> = {
  ended: {
    title: "Meeting ended",
    body: "The host has ended this meeting. All media tracks and peer connections have been closed.",
  },
  left: {
    title: "You left the meeting",
    body: "Your camera, microphone, and peer connection have been cleanly closed.",
  },
  expired: {
    title: "Meeting expired",
    body: "This meeting or invitation link is no longer active.",
  },
};

export function EndedClient({ roomId }: EndedClientProps) {
  const [reason, setReason] = useState("ended");

  useEffect(() => {
    if (typeof window !== "undefined") {
      const value = new URLSearchParams(window.location.search).get("reason");
      if (value && REASON_COPY[value]) {
        setReason(value);
      }
    }
  }, []);

  const copy = REASON_COPY[reason] ?? REASON_COPY.ended!;

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#0b0b0c] p-6 text-zinc-100">
      <div className="cal-card-enter w-full max-w-md space-y-6 rounded-2xl border border-white/[0.08] bg-[#141416] p-7 text-center shadow-[0_24px_80px_rgba(0,0,0,0.65)]">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-white/[0.08] bg-[#1c1c1f] text-zinc-300">
          <PhoneOffIcon className="h-5 w-5" />
        </div>

        <div className="space-y-2">
          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Room {roomId.slice(0, 8)}…
          </p>
          <h1 className="text-xl font-semibold tracking-tight text-white">
            {copy.title}
          </h1>
          <p className="text-[13.5px] leading-6 text-zinc-400">{copy.body}</p>
        </div>

        <div className="flex flex-wrap justify-center gap-2.5">
          <Link
            href="/"
            className="cal-transition inline-flex items-center gap-1.5 rounded-lg bg-white px-4 py-2 text-[13px] font-semibold text-zinc-950 hover:bg-zinc-200 active:scale-[0.98]"
          >
            <ArrowLeftIcon className="h-3.5 w-3.5" />
            <span>Back to home</span>
          </Link>
          {reason === "left" ? (
            <Link
              href={`/meeting/${encodeURIComponent(roomId)}/join`}
              className="cal-transition rounded-lg border border-white/[0.1] bg-[#1f1f23] px-4 py-2 text-[13px] font-semibold text-zinc-100 hover:border-white/[0.18] hover:bg-[#27272c] active:scale-[0.98]"
            >
              Rejoin room
            </Link>
          ) : null}
        </div>
      </div>
    </main>
  );
}
