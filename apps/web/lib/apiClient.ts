import { getApiBaseUrl } from "./config.ts";
import type { MeetingRole } from "./sessionStore.ts";

export type MeetingStatus = "WAITING" | "ACTIVE" | "ENDED" | "EXPIRED";
export type ParticipantStatus =
  | "JOINING"
  | "CONNECTED"
  | "RECONNECTING"
  | "DISCONNECTED"
  | "LEFT";

export interface SafeMeetingDto {
  roomId: string;
  title: string;
  status: MeetingStatus;
  maxParticipants: 2;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  inviteExpiresAt: string;
}

export interface SafeParticipantDto {
  participantId: string;
  displayName: string;
  role: MeetingRole;
  status: ParticipantStatus;
  joinedAt: string;
  lastSeenAt: string;
  leftAt?: string;
}

export interface CreateMeetingResponse {
  meeting: SafeMeetingDto;
  inviteUrl: string;
  hostToken: string;
}

export interface JoinMeetingResponse {
  roomId: string;
  participant: SafeParticipantDto;
  participantSessionToken: string;
  socketToken: string;
  iceServers: RTCIceServer[];
}

export type JoinMeetingPayload =
  | { mode: "host"; hostToken: string; displayName?: string }
  | { mode: "guest"; inviteToken: string; displayName: string }
  | { mode: "reconnect"; participantSessionToken: string };

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

async function apiRequest<T>(
  path: string,
  options: {
    method?: "GET" | "POST";
    body?: unknown;
    bearerToken?: string;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.bearerToken) {
    headers["Authorization"] = `Bearer ${options.bearerToken}`;
  }

  let response: Response;
  try {
    response = await fetch(`${getApiBaseUrl()}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new ApiClientError(
      0,
      "NETWORK_ERROR",
      "Unable to reach the meeting server. Check your connection and try again.",
    );
  }

  let json: {
    data?: T;
    error?: { code?: string; message?: string };
  } | null;
  try {
    json = (await response.json()) as {
      data?: T;
      error?: { code?: string; message?: string };
    };
  } catch {
    json = null;
  }

  if (!response.ok || !json?.data) {
    const code = json?.error?.code ?? "REQUEST_FAILED";
    const message =
      json?.error?.message ?? `Request failed with status ${response.status}.`;
    throw new ApiClientError(response.status, code, message);
  }

  return json.data;
}

export function createMeeting(input: {
  title?: string;
  hostDisplayName?: string;
}): Promise<CreateMeetingResponse> {
  return apiRequest<CreateMeetingResponse>("/api/v1/meetings", {
    method: "POST",
    body: input,
  });
}

export function getMeetingMetadata(
  roomId: string,
): Promise<{ meeting: SafeMeetingDto }> {
  return apiRequest<{ meeting: SafeMeetingDto }>(
    `/api/v1/meetings/${encodeURIComponent(roomId)}`,
  );
}

export function joinMeeting(
  roomId: string,
  payload: JoinMeetingPayload,
): Promise<JoinMeetingResponse> {
  return apiRequest<JoinMeetingResponse>(
    `/api/v1/meetings/${encodeURIComponent(roomId)}/join`,
    {
      method: "POST",
      body: payload,
    },
  );
}

export function leaveMeeting(
  roomId: string,
  participantSessionToken: string,
): Promise<{ participant: SafeParticipantDto }> {
  return apiRequest<{ participant: SafeParticipantDto }>(
    `/api/v1/meetings/${encodeURIComponent(roomId)}/leave`,
    {
      method: "POST",
      bearerToken: participantSessionToken,
    },
  );
}

export interface SafeChatMessageDto {
  messageId: string;
  roomId: string;
  senderParticipantId: string;
  senderDisplayName: string;
  type: "TEXT";
  text: string;
  createdAt: string;
}

export function listParticipants(
  roomId: string,
  participantSessionToken: string,
): Promise<{ participants: SafeParticipantDto[] }> {
  return apiRequest<{ participants: SafeParticipantDto[] }>(
    `/api/v1/meetings/${encodeURIComponent(roomId)}/participants`,
    {
      bearerToken: participantSessionToken,
    },
  );
}

export function getChatHistory(
  roomId: string,
  participantSessionToken: string,
  options: { before?: string; limit?: number } = {},
): Promise<{ messages: SafeChatMessageDto[]; nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (options.before) {
    params.set("before", options.before);
  }
  if (options.limit !== undefined) {
    params.set("limit", String(options.limit));
  }
  const qs = params.toString();
  return apiRequest<{ messages: SafeChatMessageDto[]; nextCursor: string | null }>(
    `/api/v1/meetings/${encodeURIComponent(roomId)}/messages${qs ? `?${qs}` : ""}`,
    {
      bearerToken: participantSessionToken,
    },
  );
}

export function sendChatMessage(
  roomId: string,
  participantSessionToken: string,
  payload: { messageId: string; text: string },
): Promise<{ message: SafeChatMessageDto }> {
  return apiRequest<{ message: SafeChatMessageDto }>(
    `/api/v1/meetings/${encodeURIComponent(roomId)}/messages`,
    {
      method: "POST",
      body: payload,
      bearerToken: participantSessionToken,
    },
  );
}

export function endMeeting(
  roomId: string,
  participantSessionToken: string,
): Promise<{ meeting: SafeMeetingDto }> {
  return apiRequest<{ meeting: SafeMeetingDto }>(
    `/api/v1/meetings/${encodeURIComponent(roomId)}/end`,
    {
      method: "POST",
      bearerToken: participantSessionToken,
    },
  );
}
