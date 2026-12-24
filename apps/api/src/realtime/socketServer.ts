import crypto from "node:crypto";
import type { Server as HttpServer } from "node:http";
import type { Types } from "mongoose";
import { Server as SocketIOServer, type Socket } from "socket.io";
import { AppError } from "../middleware/errorHandler.js";
import { MeetingModel } from "../models/meeting.model.js";
import { ParticipantModel } from "../models/participant.model.js";
import type {
  ChatService,
  SafeChatMessageDto,
} from "../modules/chat/chat.service.js";
import { toSafeParticipantDto } from "../modules/meetings/meeting.service.js";
import { logger } from "../utils/logger.js";
import { type MeetingRole, verifySocketToken } from "../utils/tokens.js";
import { SlidingWindowLimiter } from "./rateLimiter.js";
import {
  chatSendSocketPayloadSchema,
  participantStatePayloadSchema,
  roomJoinPayloadSchema,
  type SocketAckResponse,
  webrtcAnswerPayloadSchema,
  webrtcIceCandidatePayloadSchema,
  webrtcOfferPayloadSchema,
} from "./signaling.schemas.js";

export interface SocketServerOptions {
  allowedOrigins: string[];
  sessionSigningSecret?: string;
  reconnectGraceSeconds?: number;
  chatService?: ChatService;
}

export interface MeetingRealtimePublisher {
  notifyParticipantLeft(roomId: string, participantId: string): Promise<void>;
  notifyMeetingEnded(roomId: string, endedAt: string): Promise<void>;
  notifyChatMessage(roomId: string, message: SafeChatMessageDto): Promise<void>;
  close(): Promise<void>;
}

interface VerifiedSocketData {
  roomId: string;
  meetingObjectId: Types.ObjectId;
  participantId: string;
  role: MeetingRole;
  displayName: string;
  joined: boolean;
}

interface MediaState {
  audioEnabled: boolean;
  videoEnabled: boolean;
}

function roomChannel(roomId: string): string {
  return `room:${roomId}`;
}

type SocketErrorAck = Extract<SocketAckResponse<never>, { ok: false }>;

function makeErrorAck(code: string, message: string): SocketErrorAck {
  return {
    ok: false,
    error: { code, message },
    requestId: `req_${crypto.randomUUID()}`,
  };
}

function sendAck<T>(
  ack: unknown,
  response: SocketAckResponse<T>,
): void {
  if (typeof ack === "function") {
    (ack as (res: SocketAckResponse<T>) => void)(response);
  }
}

function emitSocketError(
  socket: Socket,
  code: string,
  message: string,
  ack?: unknown,
): void {
  const errResponse = makeErrorAck(code, message);
  socket.emit("server:error", {
    code: errResponse.error.code,
    message: errResponse.error.message,
    requestId: errResponse.requestId,
  });
  sendAck(ack, errResponse);
}

export function createRealtimeGateway(
  httpServer: HttpServer,
  options: SocketServerOptions,
): { io: SocketIOServer; publisher: MeetingRealtimePublisher } {
  const allowed = new Set(options.allowedOrigins);
  const graceMs = (options.reconnectGraceSeconds ?? 45) * 1000;
  const limiter = new SlidingWindowLimiter();

  const participantSockets = new Map<string, Set<string>>();
  const disconnectTimers = new Map<string, NodeJS.Timeout>();
  const mediaStateByParticipant = new Map<string, MediaState>();

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin || allowed.has(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      methods: ["GET", "POST"],
    },
    maxHttpBufferSize: 96 * 1024,
  });

  // Handshake authentication: verify short-lived signed socketToken and DB membership.
  io.use(async (socket, next) => {
    if (!options.sessionSigningSecret) {
      next(new Error("UNAUTHORIZED"));
      return;
    }

    const rawToken =
      typeof socket.handshake.auth?.token === "string"
        ? socket.handshake.auth.token
        : null;
    if (!rawToken) {
      next(new Error("UNAUTHORIZED"));
      return;
    }

    const claims = verifySocketToken(rawToken, options.sessionSigningSecret);
    if (!claims) {
      next(new Error("UNAUTHORIZED"));
      return;
    }

    try {
      const now = new Date();
      const meeting = await MeetingModel.findOne({ roomId: claims.roomId });
      if (
        !meeting ||
        (meeting.status !== "WAITING" && meeting.status !== "ACTIVE") ||
        (meeting.roomExpiresAt && now > meeting.roomExpiresAt)
      ) {
        next(new Error("MEETING_UNAVAILABLE"));
        return;
      }

      const participant = await ParticipantModel.findOne({
        meetingId: meeting._id,
        participantId: claims.participantId,
      });
      if (
        !participant ||
        participant.role !== claims.role ||
        participant.status === "LEFT"
      ) {
        next(new Error("UNAUTHORIZED"));
        return;
      }

      if (
        (participant.status === "DISCONNECTED" ||
          participant.status === "RECONNECTING") &&
        participant.reconnectUntil &&
        now > participant.reconnectUntil
      ) {
        next(new Error("RECONNECT_EXPIRED"));
        return;
      }

      const verified: VerifiedSocketData = {
        roomId: meeting.roomId,
        meetingObjectId: meeting._id,
        participantId: participant.participantId,
        role: participant.role,
        displayName: participant.displayName,
        joined: false,
      };
      socket.data = verified;
      next();
    } catch (err) {
      logger.error("Socket auth error", {
        errorName: err instanceof Error ? err.name : "SocketAuthError",
      });
      next(new Error("UNAUTHORIZED"));
    }
  });

  function clearGraceTimer(participantId: string): void {
    const timer = disconnectTimers.get(participantId);
    if (timer) {
      clearTimeout(timer);
      disconnectTimers.delete(participantId);
    }
  }

  io.on("connection", (socket) => {
    const data = socket.data as VerifiedSocketData;
    const { roomId, meetingObjectId, participantId } = data;
    const channel = roomChannel(roomId);

    const checkRate = (bucket: string, max: number, windowMs: number): boolean =>
      limiter.allow(`${socket.id}:${bucket}`, max, windowMs);

    socket.on("room:join", async (rawPayload: unknown, ack?: unknown) => {
      if (!checkRate("join", 10, 10_000)) {
        emitSocketError(socket, "RATE_LIMITED", "Too many join requests.", ack);
        return;
      }

      const parsed = roomJoinPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        emitSocketError(socket, "VALIDATION_ERROR", "Invalid room:join payload.", ack);
        return;
      }
      if (parsed.data?.roomId && parsed.data.roomId !== roomId) {
        emitSocketError(
          socket,
          "FORBIDDEN",
          "Cannot join a room outside your authorized session.",
          ack,
        );
        return;
      }

      try {
        const now = new Date();
        const meeting = await MeetingModel.findOne({
          _id: meetingObjectId,
          status: { $in: ["WAITING", "ACTIVE"] },
        });
        if (!meeting || (meeting.roomExpiresAt && now > meeting.roomExpiresAt)) {
          emitSocketError(
            socket,
            "MEETING_ENDED",
            "This meeting is no longer active.",
            ack,
          );
          return;
        }

        const participant = await ParticipantModel.findOneAndUpdate(
          {
            meetingId: meetingObjectId,
            participantId,
            status: { $ne: "LEFT" },
          },
          {
            $set: {
              status: "CONNECTED",
              lastSeenAt: now,
              reconnectUntil: new Date(now.getTime() + graceMs),
            },
          },
          { returnDocument: "after" },
        );

        if (!participant) {
          emitSocketError(
            socket,
            "UNAUTHORIZED",
            "Participant session is no longer active.",
            ack,
          );
          return;
        }

        clearGraceTimer(participantId);
        const existingSockets = participantSockets.get(participantId) ?? new Set<string>();
        const hadActiveSocket = existingSockets.size > 0;
        existingSockets.add(socket.id);
        participantSockets.set(participantId, existingSockets);

        await socket.join(channel);
        data.joined = true;

        if (!mediaStateByParticipant.has(participantId)) {
          mediaStateByParticipant.set(participantId, {
            audioEnabled: true,
            videoEnabled: true,
          });
        }

        const activeParticipants = await ParticipantModel.find({
          meetingId: meetingObjectId,
          status: { $ne: "LEFT" },
        }).sort({ joinedAt: 1 });

        const roster = activeParticipants.map((p) => ({
          ...toSafeParticipantDto(p),
          media: mediaStateByParticipant.get(p.participantId) ?? {
            audioEnabled: true,
            videoEnabled: true,
          },
        }));

        const selfDto = {
          ...toSafeParticipantDto(participant),
          media: mediaStateByParticipant.get(participantId)!,
        };

        const joinedPayload = {
          roomId,
          self: selfDto,
          participants: roster,
        };

        socket.emit("room:joined", joinedPayload);
        sendAck(ack, { ok: true, data: joinedPayload });

        if (!hadActiveSocket) {
          socket.to(channel).emit("participant:joined", {
            roomId,
            participant: selfDto,
          });
        }
      } catch (err) {
        logger.error("Socket room:join failed", {
          roomId,
          errorName: err instanceof Error ? err.name : "JoinError",
        });
        emitSocketError(socket, "INTERNAL_ERROR", "Unable to join room.", ack);
      }
    });

    socket.on("participant:state", async (rawPayload: unknown, ack?: unknown) => {
      if (!data.joined) {
        emitSocketError(socket, "NOT_IN_ROOM", "Join room first.", ack);
        return;
      }
      if (!checkRate("state", 30, 10_000)) {
        emitSocketError(socket, "RATE_LIMITED", "Too many state updates.", ack);
        return;
      }

      const parsed = participantStatePayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        emitSocketError(
          socket,
          "VALIDATION_ERROR",
          "Invalid participant:state payload.",
          ack,
        );
        return;
      }
      if (parsed.data.roomId !== roomId) {
        emitSocketError(socket, "FORBIDDEN", "Cross-room update rejected.", ack);
        return;
      }

      const nextMedia: MediaState = {
        audioEnabled: parsed.data.audioEnabled,
        videoEnabled: parsed.data.videoEnabled,
      };
      mediaStateByParticipant.set(participantId, nextMedia);

      await ParticipantModel.updateOne(
        { meetingId: meetingObjectId, participantId, status: { $ne: "LEFT" } },
        { $set: { lastSeenAt: new Date() } },
      );

      const stateEvent = {
        roomId,
        participantId,
        audioEnabled: nextMedia.audioEnabled,
        videoEnabled: nextMedia.videoEnabled,
      };
      socket.to(channel).emit("participant:state", stateEvent);
      sendAck(ack, { ok: true, data: stateEvent });
    });

    async function relayToPeer(
      eventName: "webrtc:offer" | "webrtc:answer" | "webrtc:ice-candidate",
      targetParticipantId: string,
      payload: Record<string, unknown>,
      ack?: unknown,
    ): Promise<void> {
      if (targetParticipantId === participantId) {
        emitSocketError(
          socket,
          "INVALID_TARGET",
          "Cannot relay signaling to yourself.",
          ack,
        );
        return;
      }

      const activeMeeting = await MeetingModel.findOne({
        _id: meetingObjectId,
        status: { $in: ["WAITING", "ACTIVE"] },
        activeParticipantIds: { $all: [participantId, targetParticipantId] },
      }).lean();

      if (!activeMeeting) {
        emitSocketError(
          socket,
          "FORBIDDEN",
          "Target participant is not an active member of this room.",
          ack,
        );
        return;
      }

      const targetSocketIds = participantSockets.get(targetParticipantId);
      if (!targetSocketIds || targetSocketIds.size === 0) {
        emitSocketError(
          socket,
          "PEER_UNAVAILABLE",
          "Target participant is not currently connected.",
          ack,
        );
        return;
      }

      const outbound = {
        ...payload,
        roomId,
        fromParticipantId: participantId,
      };
      for (const targetSocketId of targetSocketIds) {
        io.to(targetSocketId).emit(eventName, outbound);
      }
      sendAck(ack, { ok: true, data: { relayed: true } });
    }

    socket.on("webrtc:offer", async (rawPayload: unknown, ack?: unknown) => {
      if (!data.joined) {
        emitSocketError(socket, "NOT_IN_ROOM", "Join room first.", ack);
        return;
      }
      if (!checkRate("sdp", 30, 10_000)) {
        emitSocketError(socket, "RATE_LIMITED", "Signaling rate limit exceeded.", ack);
        return;
      }

      const parsed = webrtcOfferPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        emitSocketError(socket, "VALIDATION_ERROR", "Invalid webrtc:offer payload.", ack);
        return;
      }
      if (parsed.data.roomId !== roomId) {
        emitSocketError(socket, "FORBIDDEN", "Cross-room signaling rejected.", ack);
        return;
      }

      await relayToPeer(
        "webrtc:offer",
        parsed.data.targetParticipantId,
        {
          negotiationId: parsed.data.negotiationId,
          description: parsed.data.description,
        },
        ack,
      );
    });

    socket.on("webrtc:answer", async (rawPayload: unknown, ack?: unknown) => {
      if (!data.joined) {
        emitSocketError(socket, "NOT_IN_ROOM", "Join room first.", ack);
        return;
      }
      if (!checkRate("sdp", 30, 10_000)) {
        emitSocketError(socket, "RATE_LIMITED", "Signaling rate limit exceeded.", ack);
        return;
      }

      const parsed = webrtcAnswerPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        emitSocketError(socket, "VALIDATION_ERROR", "Invalid webrtc:answer payload.", ack);
        return;
      }
      if (parsed.data.roomId !== roomId) {
        emitSocketError(socket, "FORBIDDEN", "Cross-room signaling rejected.", ack);
        return;
      }

      await relayToPeer(
        "webrtc:answer",
        parsed.data.targetParticipantId,
        {
          negotiationId: parsed.data.negotiationId,
          description: parsed.data.description,
        },
        ack,
      );
    });

    socket.on(
      "webrtc:ice-candidate",
      async (rawPayload: unknown, ack?: unknown) => {
        if (!data.joined) {
          emitSocketError(socket, "NOT_IN_ROOM", "Join room first.", ack);
          return;
        }
        if (!checkRate("ice", 150, 10_000)) {
          emitSocketError(
            socket,
            "RATE_LIMITED",
            "ICE candidate rate limit exceeded.",
            ack,
          );
          return;
        }

        const parsed = webrtcIceCandidatePayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          emitSocketError(
            socket,
            "VALIDATION_ERROR",
            "Invalid webrtc:ice-candidate payload.",
            ack,
          );
          return;
        }
        if (parsed.data.roomId !== roomId) {
          emitSocketError(socket, "FORBIDDEN", "Cross-room signaling rejected.", ack);
          return;
        }

        await relayToPeer(
          "webrtc:ice-candidate",
          parsed.data.targetParticipantId,
          {
            candidate: parsed.data.candidate,
          },
          ack,
        );
      },
    );

    socket.on("chat:send", async (rawPayload: unknown, ack?: unknown) => {
      if (!options.chatService) {
        emitSocketError(
          socket,
          "NOT_SUPPORTED",
          "Socket chat send is not enabled.",
          ack,
        );
        return;
      }
      if (!data.joined) {
        emitSocketError(socket, "NOT_IN_ROOM", "Join room first.", ack);
        return;
      }
      if (!checkRate("chat", 20, 10_000)) {
        emitSocketError(
          socket,
          "RATE_LIMITED",
          "Too many chat messages sent too quickly.",
          ack,
        );
        return;
      }

      const parsed = chatSendSocketPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        emitSocketError(
          socket,
          "VALIDATION_ERROR",
          "Invalid chat:send payload.",
          ack,
        );
        return;
      }
      if (parsed.data.roomId !== roomId) {
        emitSocketError(
          socket,
          "FORBIDDEN",
          "Cannot send chat messages outside your authorized room.",
          ack,
        );
        return;
      }

      try {
        const [meeting, participant] = await Promise.all([
          MeetingModel.findById(meetingObjectId),
          ParticipantModel.findOne({
            meetingId: meetingObjectId,
            participantId,
          }),
        ]);
        if (!meeting || !participant) {
          emitSocketError(
            socket,
            "UNAUTHORIZED",
            "Active meeting session required.",
            ack,
          );
          return;
        }

        const result = await options.chatService.sendMessage(
          meeting,
          participant,
          {
            messageId: parsed.data.messageId,
            text: parsed.data.text,
          },
        );
        sendAck(ack, { ok: true, data: { message: result.message } });
      } catch (err) {
        if (err instanceof AppError) {
          emitSocketError(socket, err.code, err.message, ack);
          return;
        }
        logger.error("Socket chat:send persistence error", {
          roomId,
          errorName: err instanceof Error ? err.name : "ChatError",
        });
        emitSocketError(
          socket,
          "CHAT_PERSIST_FAILED",
          "Unable to save chat message.",
          ack,
        );
      }
    });

    socket.on("disconnect", async () => {
      limiter.clearPrefix(`${socket.id}:`);

      const currentSet = participantSockets.get(participantId);
      if (currentSet) {
        currentSet.delete(socket.id);
        if (currentSet.size > 0) {
          // Another socket for the same participant is already active (fast reload).
          return;
        }
        participantSockets.delete(participantId);
      }

      if (!data.joined) {
        return;
      }

      try {
        const now = new Date();
        const meeting = await MeetingModel.findById(meetingObjectId).lean();
        if (
          !meeting ||
          (meeting.status !== "WAITING" && meeting.status !== "ACTIVE")
        ) {
          mediaStateByParticipant.delete(participantId);
          return;
        }

        const reconnectUntil = new Date(now.getTime() + graceMs);
        const updated = await ParticipantModel.findOneAndUpdate(
          {
            meetingId: meetingObjectId,
            participantId,
            status: { $ne: "LEFT" },
          },
          {
            $set: {
              status: "RECONNECTING",
              lastSeenAt: now,
              reconnectUntil,
            },
          },
          { returnDocument: "after" },
        );

        if (!updated) {
          mediaStateByParticipant.delete(participantId);
          return;
        }

        io.to(channel).emit("participant:reconnecting", {
          roomId,
          participantId,
          reconnectUntil: reconnectUntil.toISOString(),
        });

        clearGraceTimer(participantId);
        const timer = setTimeout(() => {
          void (async () => {
            disconnectTimers.delete(participantId);
            if ((participantSockets.get(participantId)?.size ?? 0) > 0) {
              return;
            }
            try {
              const expiredAt = new Date();
              const finalized = await ParticipantModel.findOneAndUpdate(
                {
                  meetingId: meetingObjectId,
                  participantId,
                  status: { $in: ["RECONNECTING", "DISCONNECTED"] },
                },
                {
                  $set: {
                    status: "LEFT",
                    leftAt: expiredAt,
                    lastSeenAt: expiredAt,
                  },
                },
                { returnDocument: "after" },
              );
              if (!finalized) {
                return;
              }
              await MeetingModel.updateOne(
                { _id: meetingObjectId },
                { $pull: { activeParticipantIds: participantId } },
              );
              mediaStateByParticipant.delete(participantId);
              io.to(channel).emit("participant:left", {
                roomId,
                participantId,
                reason: "TIMEOUT",
              });
            } catch (timerErr) {
              logger.error("Failed finalizing disconnected participant", {
                roomId,
                errorName:
                  timerErr instanceof Error ? timerErr.name : "TimerError",
              });
            }
          })();
        }, graceMs);
        timer.unref();
        disconnectTimers.set(participantId, timer);
      } catch (err) {
        logger.error("Socket disconnect handler error", {
          roomId,
          errorName: err instanceof Error ? err.name : "DisconnectError",
        });
      }
    });
  });

  const publisher: MeetingRealtimePublisher = {
    async notifyParticipantLeft(roomId: string, participantId: string) {
      clearGraceTimer(participantId);
      mediaStateByParticipant.delete(participantId);

      const channel = roomChannel(roomId);
      const ids = participantSockets.get(participantId);
      participantSockets.delete(participantId);

      if (ids) {
        for (const sid of ids) {
          const s = io.sockets.sockets.get(sid);
          if (s) {
            await s.leave(channel);
            s.disconnect(true);
          }
        }
      }

      io.to(channel).emit("participant:left", {
        roomId,
        participantId,
        reason: "LEFT",
      });
    },

    async notifyMeetingEnded(roomId: string, endedAt: string) {
      const channel = roomChannel(roomId);
      io.to(channel).emit("meeting:ended", {
        roomId,
        endedAt,
      });

      // Allow the meeting:ended frame to flush before disconnecting sockets.
      await new Promise((resolve) => setTimeout(resolve, 25));

      const sockets = await io.in(channel).fetchSockets();
      for (const remote of sockets) {
        const remoteData = remote.data as Partial<VerifiedSocketData>;
        if (remoteData.participantId) {
          clearGraceTimer(remoteData.participantId);
          mediaStateByParticipant.delete(remoteData.participantId);
          participantSockets.delete(remoteData.participantId);
        }
        remote.disconnect(true);
      }
    },

    async notifyChatMessage(roomId: string, message: SafeChatMessageDto) {
      io.to(roomChannel(roomId)).emit("chat:new", { message });
    },

    async close() {
      for (const timer of disconnectTimers.values()) {
        clearTimeout(timer);
      }
      disconnectTimers.clear();
      participantSockets.clear();
      mediaStateByParticipant.clear();
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
    },
  };

  return { io, publisher };
}

export function createSocketServer(
  httpServer: HttpServer,
  options: SocketServerOptions,
): SocketIOServer {
  return createRealtimeGateway(httpServer, options).io;
}
