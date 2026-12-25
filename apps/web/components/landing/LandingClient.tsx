"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ApiClientError, createMeeting } from "../../lib/apiClient.ts";
import { parseInviteLink } from "../../lib/inviteUrl.ts";
import { saveHostDraft, saveInviteToken } from "../../lib/sessionStore.ts";
import { ArrowRightIcon, ShieldIcon } from "../ui/Icons.tsx";

export function LandingClient() {
  const router = useRouter();

  const [title, setTitle] = useState("");
  const [hostDisplayName, setHostDisplayName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [inviteInput, setInviteInput] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);

  async function handleCreateMeeting(event: FormEvent) {
    event.preventDefault();
    setCreateError(null);
    setCreating(true);

    try {
      const result = await createMeeting({
        title: title.trim() || undefined,
        hostDisplayName: hostDisplayName.trim() || undefined,
      });

      saveHostDraft(result.meeting.roomId, {
        hostToken: result.hostToken,
        inviteUrl: result.inviteUrl,
        hostDisplayName: hostDisplayName.trim() || undefined,
      });

      router.push(`/meeting/${encodeURIComponent(result.meeting.roomId)}/join`);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setCreateError(err.message);
      } else {
        setCreateError("Unable to create a meeting right now.");
      }
      setCreating(false);
    }
  }

  function handleJoinMeeting(event: FormEvent) {
    event.preventDefault();
    setJoinError(null);

    const parsed = parseInviteLink(inviteInput);
    if (!parsed.ok) {
      setJoinError(parsed.error);
      return;
    }

    saveInviteToken(parsed.roomId, parsed.token);
    router.push(`/meeting/${encodeURIComponent(parsed.roomId)}/join`);
  }

  return (
    <main className="min-h-screen bg-[#0b0b0c] text-zinc-100">
      <div className="mx-auto flex min-h-screen max-w-4xl flex-col justify-center gap-10 px-6 py-12">
        <header className="cal-card-enter max-w-xl space-y-4">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-[#141416] px-3 py-1 text-[11.5px] font-medium text-zinc-300">
            <ShieldIcon className="h-3.5 w-3.5 text-zinc-400" />
            <span>Private 1:1 WebRTC Video</span>
          </div>

          <div className="space-y-2.5">
            <h1 className="text-3xl font-semibold tracking-[-0.025em] text-white sm:text-4xl">
              Focused, private 1:1 calls in your browser.
            </h1>
            <p className="text-[14.5px] leading-6 text-zinc-400">
              Create an unguessable room, share a single-guest invite link, and
              connect peer-to-peer with clean audio/video checks before joining.
            </p>
          </div>
        </header>

        <section className="grid gap-5 md:grid-cols-2">
          <form
            className="cal-card-enter flex flex-col justify-between gap-6 rounded-2xl border border-white/[0.08] bg-[#141416] p-6 shadow-[0_24px_80px_rgba(0,0,0,0.5)]"
            onSubmit={(e) => void handleCreateMeeting(e)}
          >
            <div className="space-y-4">
              <div className="space-y-1">
                <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-white">
                  Create a meeting
                </h2>
                <p className="text-[12.5px] leading-5 text-zinc-400">
                  Start a new 1:1 room as the host and generate an invite link.
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  className="block text-[12.5px] font-medium text-zinc-200"
                  htmlFor="meeting-title"
                >
                  Meeting title{" "}
                  <span className="font-normal text-zinc-500">(optional)</span>
                </label>
                <input
                  id="meeting-title"
                  type="text"
                  maxLength={120}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Technical discussion"
                  className="cal-transition w-full rounded-lg border border-white/[0.08] bg-[#1a1a1d] px-3 py-2 text-[13px] text-zinc-100 placeholder-zinc-500 hover:border-white/[0.14] focus:border-white/25 focus:bg-[#1e1e22] focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  className="block text-[12.5px] font-medium text-zinc-200"
                  htmlFor="host-name"
                >
                  Your display name{" "}
                  <span className="font-normal text-zinc-500">(optional)</span>
                </label>
                <input
                  id="host-name"
                  type="text"
                  maxLength={60}
                  value={hostDisplayName}
                  onChange={(e) => setHostDisplayName(e.target.value)}
                  placeholder="Alice"
                  className="cal-transition w-full rounded-lg border border-white/[0.08] bg-[#1a1a1d] px-3 py-2 text-[13px] text-zinc-100 placeholder-zinc-500 hover:border-white/[0.14] focus:border-white/25 focus:bg-[#1e1e22] focus:outline-none"
                />
              </div>

              {createError ? (
                <p
                  role="alert"
                  className="cal-fade-enter rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
                >
                  {createError}
                </p>
              ) : null}
            </div>

            <button
              type="submit"
              disabled={creating}
              className="cal-transition inline-flex w-full items-center justify-center gap-2 rounded-lg bg-white px-4 py-2.5 text-[13px] font-semibold text-zinc-950 hover:bg-zinc-200 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span>{creating ? "Creating room…" : "Create meeting"}</span>
              {!creating ? <ArrowRightIcon className="h-3.5 w-3.5" /> : null}
            </button>
          </form>

          <form
            className="cal-card-enter flex flex-col justify-between gap-6 rounded-2xl border border-white/[0.08] bg-[#141416] p-6 shadow-[0_24px_80px_rgba(0,0,0,0.5)] [animation-delay:60ms]"
            onSubmit={handleJoinMeeting}
          >
            <div className="space-y-4">
              <div className="space-y-1">
                <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-white">
                  Join via invitation link
                </h2>
                <p className="text-[12.5px] leading-5 text-zinc-400">
                  Paste the invitation URL shared by the host to preview your
                  devices before joining.
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  className="block text-[12.5px] font-medium text-zinc-200"
                  htmlFor="invite-url"
                >
                  Invitation URL
                </label>
                <input
                  id="invite-url"
                  type="text"
                  value={inviteInput}
                  onChange={(e) => {
                    setInviteInput(e.target.value);
                    if (joinError) setJoinError(null);
                  }}
                  placeholder="https://.../meeting/<roomId>/join?token=..."
                  className="cal-transition w-full rounded-lg border border-white/[0.08] bg-[#1a1a1d] px-3 py-2 text-[13px] text-zinc-100 placeholder-zinc-500 hover:border-white/[0.14] focus:border-white/25 focus:bg-[#1e1e22] focus:outline-none"
                />
              </div>

              {joinError ? (
                <p
                  role="alert"
                  className="cal-fade-enter rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
                >
                  {joinError}
                </p>
              ) : null}
            </div>

            <button
              type="submit"
              className="cal-transition inline-flex w-full items-center justify-center gap-2 rounded-lg border border-white/[0.1] bg-[#1f1f23] px-4 py-2.5 text-[13px] font-semibold text-zinc-100 hover:border-white/[0.18] hover:bg-[#27272c] active:scale-[0.98]"
            >
              <span>Continue to pre-join</span>
              <ArrowRightIcon className="h-3.5 w-3.5 text-zinc-400" />
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}
