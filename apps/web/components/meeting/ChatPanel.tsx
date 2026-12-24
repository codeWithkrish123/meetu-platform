"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ApiClientError,
  sendChatMessage,
  type SafeChatMessageDto,
  type SafeParticipantDto,
} from "../../lib/apiClient.ts";

export interface ChatPanelProps {
  roomId: string;
  sessionToken: string;
  selfParticipantId: string;
  messages: SafeChatMessageDto[];
  participants: SafeParticipantDto[];
  nextCursor: string | null;
  loadingHistory: boolean;
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  onMessageSent: (message: SafeChatMessageDto) => void;
  onClose: () => void;
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function ChatPanel({
  roomId,
  sessionToken,
  selfParticipantId,
  messages,
  participants,
  nextCursor,
  loadingHistory,
  loadingEarlier,
  onLoadEarlier,
  onMessageSent,
  onClose,
}: ChatPanelProps) {
  const [tab, setTab] = useState<"chat" | "participants">("chat");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const pendingMessageIdRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (tab === "chat") {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length, tab]);

  async function submitMessage(textValue: string) {
    const trimmed = textValue.trim();
    if (!trimmed || sending) {
      return;
    }

    const messageId = pendingMessageIdRef.current ?? crypto.randomUUID();
    pendingMessageIdRef.current = messageId;
    setSending(true);
    setSendError(null);

    try {
      const res = await sendChatMessage(roomId, sessionToken, {
        messageId,
        text: trimmed,
      });
      pendingMessageIdRef.current = null;
      setDraft("");
      onMessageSent(res.message);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setSendError(err.message);
      } else {
        setSendError("Failed to save message. Click Send to retry.");
      }
    } finally {
      setSending(false);
    }
  }

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    void submitMessage(draft);
  }

  return (
    <aside className="flex h-[540px] w-full flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-xl lg:h-full lg:w-96">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-1 rounded-lg bg-slate-950 p-1">
          <button
            type="button"
            onClick={() => setTab("chat")}
            className={`rounded-md px-3 py-1 text-xs font-medium transition ${
              tab === "chat"
                ? "bg-indigo-500 text-white"
                : "text-slate-400 hover:text-white"
            }`}
          >
            Chat ({messages.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("participants")}
            className={`rounded-md px-3 py-1 text-xs font-medium transition ${
              tab === "participants"
                ? "bg-indigo-500 text-white"
                : "text-slate-400 hover:text-white"
            }`}
          >
            History ({participants.length})
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="rounded-md px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-white"
        >
          Close
        </button>
      </div>

      {tab === "chat" ? (
        <>
          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {nextCursor ? (
              <div className="text-center">
                <button
                  type="button"
                  onClick={onLoadEarlier}
                  disabled={loadingEarlier}
                  className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  {loadingEarlier ? "Loading…" : "Load earlier messages"}
                </button>
              </div>
            ) : null}

            {loadingHistory ? (
              <p className="text-center text-xs text-slate-400">
                Loading chat history…
              </p>
            ) : messages.length === 0 ? (
              <p className="text-center text-xs text-slate-400">
                No messages yet. Messages sent here are saved in MongoDB.
              </p>
            ) : (
              messages.map((msg) => {
                const isSelf = msg.senderParticipantId === selfParticipantId;
                return (
                  <div
                    key={msg.messageId}
                    className={`flex flex-col gap-1 ${
                      isSelf ? "items-end" : "items-start"
                    }`}
                  >
                    <div className="flex items-center gap-2 text-[11px] text-slate-400">
                      <span className="font-medium text-slate-300">
                        {isSelf ? "You" : msg.senderDisplayName}
                      </span>
                      <span>{formatTime(msg.createdAt)}</span>
                    </div>
                    <div
                      className={`max-w-[85%] break-words whitespace-pre-wrap rounded-xl px-3.5 py-2 text-sm ${
                        isSelf
                          ? "bg-indigo-600 text-white"
                          : "border border-slate-800 bg-slate-950 text-slate-100"
                      }`}
                    >
                      {msg.text}
                    </div>
                  </div>
                );
              })
            )}
            <div ref={bottomRef} />
          </div>

          <form
            onSubmit={handleFormSubmit}
            className="space-y-2 border-t border-slate-800 p-3"
          >
            {sendError ? (
              <p
                role="alert"
                className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-200"
              >
                {sendError}
              </p>
            ) : null}
            <div className="flex gap-2">
              <input
                type="text"
                maxLength={2000}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  pendingMessageIdRef.current = null;
                  if (sendError) setSendError(null);
                }}
                placeholder="Type a message..."
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || draft.trim().length === 0}
                className="rounded-lg bg-indigo-500 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {sending ? "…" : sendError ? "Retry" : "Send"}
              </button>
            </div>
          </form>
        </>
      ) : (
        <div className="flex-1 space-y-2.5 overflow-y-auto px-4 py-4">
          {participants.length === 0 ? (
            <p className="text-center text-xs text-slate-400">
              Loading participant history…
            </p>
          ) : (
            participants.map((p) => (
              <div
                key={p.participantId}
                className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-100">
                    {p.displayName} ({p.role})
                  </span>
                  <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                    {p.status}
                  </span>
                </div>
                <p className="mt-1 text-slate-400">
                  Joined: {formatTime(p.joinedAt)}
                  {p.leftAt ? ` · Left: ${formatTime(p.leftAt)}` : ""}
                </p>
              </div>
            ))
          )}
        </div>
      )}
    </aside>
  );
}
