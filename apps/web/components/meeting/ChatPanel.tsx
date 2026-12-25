"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ApiClientError,
  sendChatMessage,
  type SafeChatMessageDto,
  type SafeParticipantDto,
} from "../../lib/apiClient.ts";
import { CloseIcon, MessageIcon, SendIcon, UsersIcon } from "../ui/Icons.tsx";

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
    <aside className="cal-panel-enter flex h-[500px] w-full flex-col rounded-2xl border border-white/[0.08] bg-[#141416] shadow-[0_24px_80px_rgba(0,0,0,0.55)] lg:h-full lg:w-[360px]">
      <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2.5">
        <div className="flex items-center gap-1 rounded-lg bg-[#1c1c1f] p-1">
          <button
            type="button"
            onClick={() => setTab("chat")}
            className={`cal-transition inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium ${
              tab === "chat"
                ? "bg-white text-zinc-950 shadow-sm"
                : "text-zinc-400 hover:text-zinc-100"
            }`}
          >
            <MessageIcon className="h-3.5 w-3.5" />
            <span>Chat ({messages.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setTab("participants")}
            className={`cal-transition inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium ${
              tab === "participants"
                ? "bg-white text-zinc-950 shadow-sm"
                : "text-zinc-400 hover:text-zinc-100"
            }`}
          >
            <UsersIcon className="h-3.5 w-3.5" />
            <span>People ({participants.length})</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          className="cal-transition inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/[0.08] hover:text-white"
        >
          <CloseIcon className="h-4 w-4" />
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
                  className="cal-transition rounded-lg border border-white/[0.08] bg-[#1c1c1f] px-3 py-1 text-[11.5px] font-medium text-zinc-300 hover:bg-[#252529] disabled:opacity-50"
                >
                  {loadingEarlier ? "Loading…" : "Load earlier messages"}
                </button>
              </div>
            ) : null}

            {loadingHistory ? (
              <p className="text-center text-xs text-zinc-500">
                Loading chat history…
              </p>
            ) : messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 py-8 text-center">
                <p className="text-xs font-medium text-zinc-300">
                  No messages yet
                </p>
                <p className="max-w-[220px] text-[11.5px] text-zinc-500">
                  Messages sent here are persisted for participants in this room.
                </p>
              </div>
            ) : (
              messages.map((msg) => {
                const isSelf = msg.senderParticipantId === selfParticipantId;
                return (
                  <div
                    key={msg.messageId}
                    className={`cal-fade-enter flex flex-col gap-1 ${
                      isSelf ? "items-end" : "items-start"
                    }`}
                  >
                    <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                      <span className="font-medium text-zinc-400">
                        {isSelf ? "You" : msg.senderDisplayName}
                      </span>
                      <span>{formatTime(msg.createdAt)}</span>
                    </div>
                    <div
                      className={`max-w-[85%] break-words whitespace-pre-wrap rounded-xl px-3.5 py-2 text-[13px] leading-5 ${
                        isSelf
                          ? "bg-white text-zinc-950"
                          : "border border-white/[0.08] bg-[#1c1c1f] text-zinc-100"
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
            className="space-y-2 border-t border-white/[0.08] p-3"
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
                placeholder="Type a message…"
                className="cal-transition min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#1a1a1d] px-3 py-2 text-[13px] text-zinc-100 placeholder-zinc-500 hover:border-white/[0.14] focus:border-white/25 focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || draft.trim().length === 0}
                aria-label={sendError ? "Retry sending message" : "Send message"}
                className="cal-transition inline-flex items-center justify-center gap-1.5 rounded-lg bg-white px-3 py-2 text-[12.5px] font-semibold text-zinc-950 hover:bg-zinc-200 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {sending ? (
                  "…"
                ) : sendError ? (
                  "Retry"
                ) : (
                  <SendIcon className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </form>
        </>
      ) : (
        <div className="flex-1 space-y-2.5 overflow-y-auto px-4 py-4">
          {participants.length === 0 ? (
            <p className="text-center text-xs text-zinc-500">
              Loading participant history…
            </p>
          ) : (
            participants.map((p) => (
              <div
                key={p.participantId}
                className="rounded-xl border border-white/[0.08] bg-[#1a1a1d] p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-zinc-100">
                    {p.displayName}{" "}
                    <span className="text-[11px] font-normal text-zinc-500">
                      · {p.role}
                    </span>
                  </span>
                  <span className="rounded-full border border-white/[0.08] bg-[#222226] px-2 py-0.5 text-[10.5px] font-medium text-zinc-300">
                    {p.status}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] text-zinc-500">
                  Joined {formatTime(p.joinedAt)}
                  {p.leftAt ? ` · Left ${formatTime(p.leftAt)}` : ""}
                </p>
              </div>
            ))
          )}
        </div>
      )}
    </aside>
  );
}
