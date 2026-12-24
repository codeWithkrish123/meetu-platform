"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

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
    <main className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-slate-50">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center shadow-xl">
        <div className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Room {roomId.slice(0, 8)}…
          </p>
          <h1 className="text-2xl font-semibold text-white">{copy.title}</h1>
          <p className="text-sm leading-6 text-slate-300">{copy.body}</p>
        </div>

        <div className="flex flex-wrap justify-center gap-3">
          <Link
            href="/"
            className="rounded-lg bg-indigo-500 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-400"
          >
            Back to home
          </Link>
          {reason === "left" ? (
            <Link
              href={`/meeting/${encodeURIComponent(roomId)}/join`}
              className="rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700"
            >
              Rejoin room
            </Link>
          ) : null}
        </div>
      </div>
    </main>
  );
}
