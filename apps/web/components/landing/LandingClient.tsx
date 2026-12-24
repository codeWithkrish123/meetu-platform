"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ApiClientError, createMeeting } from "../../lib/apiClient.ts";
import { parseInviteLink } from "../../lib/inviteUrl.ts";
import { saveHostDraft, saveInviteToken } from "../../lib/sessionStore.ts";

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
    <main className="min-h-screen bg-slate-950 text-slate-50">
      <div className="mx-auto flex min-h-screen max-w-5xl flex-col justify-center gap-10 px-6 py-12">
        <header className="max-w-2xl space-y-3">
          <span className="inline-flex items-center rounded-full border border-indigo-400/30 bg-indigo-500/10 px-3 py-1 text-xs font-medium tracking-wide text-indigo-300">
            One-to-One Video Communication
          </span>
          <h1 className="text-3xl font-semibold tracking-tight text-white sm:text-5xl">
            Private, reliable 1:1 video calls in your browser.
          </h1>
          <p className="text-base leading-7 text-slate-300">
            Create an unguessable room, share a single-guest invitation link, and
            connect peer-to-peer over WebRTC with clean reconnection handling.
          </p>
        </header>

        <section className="grid gap-6 md:grid-cols-2">
          <form
            className="flex flex-col justify-between gap-6 rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-xl"
            onSubmit={(e) => void handleCreateMeeting(e)}
          >
            <div className="space-y-4">
              <div>
                <h2 className="text-xl font-semibold text-white">
                  Create a meeting
                </h2>
                <p className="mt-1 text-sm text-slate-400">
                  Start a new 1:1 room as the host and generate an invite link.
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  className="block text-sm font-medium text-slate-200"
                  htmlFor="meeting-title"
                >
                  Meeting title <span className="text-slate-400">(optional)</span>
                </label>
                <input
                  id="meeting-title"
                  type="text"
                  maxLength={120}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Technical discussion"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  className="block text-sm font-medium text-slate-200"
                  htmlFor="host-name"
                >
                  Your display name <span className="text-slate-400">(optional)</span>
                </label>
                <input
                  id="host-name"
                  type="text"
                  maxLength={60}
                  value={hostDisplayName}
                  onChange={(e) => setHostDisplayName(e.target.value)}
                  placeholder="Alice"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
                />
              </div>

              {createError ? (
                <p
                  role="alert"
                  className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
                >
                  {createError}
                </p>
              ) : null}
            </div>

            <button
              type="submit"
              disabled={creating}
              className="w-full rounded-lg bg-indigo-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {creating ? "Creating room..." : "Create meeting"}
            </button>
          </form>

          <form
            className="flex flex-col justify-between gap-6 rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-xl"
            onSubmit={handleJoinMeeting}
          >
            <div className="space-y-4">
              <div>
                <h2 className="text-xl font-semibold text-white">
                  Join via invitation link
                </h2>
                <p className="mt-1 text-sm text-slate-400">
                  Paste the invitation URL shared by the host to preview your
                  devices before joining.
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  className="block text-sm font-medium text-slate-200"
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
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
                />
              </div>

              {joinError ? (
                <p
                  role="alert"
                  className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
                >
                  {joinError}
                </p>
              ) : null}
            </div>

            <button
              type="submit"
              className="w-full rounded-lg border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-700"
            >
              Continue to pre-join
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}
