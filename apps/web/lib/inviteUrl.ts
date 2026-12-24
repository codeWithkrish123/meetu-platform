const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{12,64}$/;
const JOIN_PATH_PATTERN = /^\/meeting\/([A-Za-z0-9_-]{12,64})\/join\/?$/;

export type ParsedInviteLink =
  | { ok: true; roomId: string; token: string }
  | { ok: false; error: string };

export function parseInviteLink(rawInput: string): ParsedInviteLink {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: "Paste a meeting invitation link." };
  }

  let url: URL;
  try {
    url = trimmed.startsWith("/")
      ? new URL(trimmed, "https://invite.local")
      : new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "That does not look like a valid invitation URL.",
    };
  }

  if (
    !trimmed.startsWith("/") &&
    url.protocol !== "http:" &&
    url.protocol !== "https:"
  ) {
    return { ok: false, error: "Only http and https invitation links are supported." };
  }

  const match = JOIN_PATH_PATTERN.exec(url.pathname);
  const roomId = match?.[1];
  if (!roomId || !ROOM_ID_PATTERN.test(roomId)) {
    return {
      ok: false,
      error: "Invitation link must match /meeting/<roomId>/join?token=...",
    };
  }

  const token = url.searchParams.get("token")?.trim() ?? "";
  if (token.length < 16) {
    return {
      ok: false,
      error: "Invitation link is missing a valid invite token.",
    };
  }

  return { ok: true, roomId, token };
}
