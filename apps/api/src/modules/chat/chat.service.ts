import { AppError } from "../../middleware/errorHandler.js";
import {
  type ChatMessageDocument,
  ChatMessageModel,
} from "../../models/chatMessage.model.js";
import type { MeetingDocument } from "../../models/meeting.model.js";
import type { ParticipantDocument } from "../../models/participant.model.js";
import type { MeetingRealtimePublisher } from "../../realtime/socketServer.js";
import type { GetChatHistoryQuery, SendChatInput } from "./chat.schemas.js";

export interface SafeChatMessageDto {
  messageId: string;
  roomId: string;
  senderParticipantId: string;
  senderDisplayName: string;
  type: "TEXT";
  text: string;
  createdAt: string;
}

export function toSafeChatMessageDto(
  doc: ChatMessageDocument,
  roomId: string,
): SafeChatMessageDto {
  return {
    messageId: doc.messageId,
    roomId,
    senderParticipantId: doc.senderParticipantId,
    senderDisplayName: doc.senderDisplayName,
    type: doc.type,
    text: doc.text,
    createdAt: doc.createdAt.toISOString(),
  };
}

function isMongoDuplicateKeyError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const record = err as { code?: unknown; cause?: { code?: unknown } };
  return record.code === 11000 || record.cause?.code === 11000;
}

function parseBeforeCursor(
  before: string,
): { date: Date; messageId?: string } | null {
  const sepIdx = before.indexOf("|");
  if (sepIdx === -1) {
    const date = new Date(before);
    return Number.isNaN(date.getTime()) ? null : { date };
  }

  const isoPart = before.slice(0, sepIdx);
  const idPart = before.slice(sepIdx + 1);
  const date = new Date(isoPart);
  if (Number.isNaN(date.getTime()) || !/^[A-Za-z0-9_-]{8,64}$/.test(idPart)) {
    return null;
  }
  return { date, messageId: idPart };
}

export class ChatService {
  private publisher?: MeetingRealtimePublisher;

  constructor(
    private readonly maxLength: number,
    publisher?: MeetingRealtimePublisher,
  ) {
    this.publisher = publisher;
  }

  setRealtimePublisher(publisher: MeetingRealtimePublisher): void {
    this.publisher = publisher;
  }

  getMaxLength(): number {
    return this.maxLength;
  }

  async sendMessage(
    meeting: MeetingDocument,
    participant: ParticipantDocument,
    input: SendChatInput,
  ): Promise<{ message: SafeChatMessageDto; duplicate: boolean }> {
    if (meeting.status === "ENDED") {
      throw new AppError(410, "MEETING_ENDED", "This meeting has ended.");
    }
    if (meeting.status === "EXPIRED") {
      throw new AppError(410, "MEETING_EXPIRED", "This meeting has expired.");
    }
    if (participant.status === "LEFT") {
      throw new AppError(
        403,
        "SESSION_LEFT",
        "Participants who have left cannot send messages.",
      );
    }

    const trimmedText = input.text.trim();
    if (trimmedText.length === 0 || trimmedText.length > this.maxLength) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        `Message text must be between 1 and ${this.maxLength} characters.`,
      );
    }

    try {
      const created = await ChatMessageModel.create({
        messageId: input.messageId,
        meetingId: meeting._id,
        senderParticipantId: participant.participantId,
        senderDisplayName: participant.displayName,
        type: "TEXT",
        text: trimmedText,
        createdAt: new Date(),
      });

      const dto = toSafeChatMessageDto(created, meeting.roomId);
      if (this.publisher) {
        await this.publisher.notifyChatMessage(meeting.roomId, dto);
      }
      return { message: dto, duplicate: false };
    } catch (err) {
      if (!isMongoDuplicateKeyError(err)) {
        throw err;
      }

      const existing = await ChatMessageModel.findOne({
        meetingId: meeting._id,
        messageId: input.messageId,
      });
      if (!existing) {
        throw err;
      }
      if (existing.senderParticipantId !== participant.participantId) {
        throw new AppError(
          409,
          "MESSAGE_ID_CONFLICT",
          "Message identifier conflicts with an existing message.",
        );
      }

      return {
        message: toSafeChatMessageDto(existing, meeting.roomId),
        duplicate: true,
      };
    }
  }

  async getHistory(
    meeting: MeetingDocument,
    query: GetChatHistoryQuery,
  ): Promise<{ messages: SafeChatMessageDto[]; nextCursor: string | null }> {
    const filter: Record<string, unknown> = {
      meetingId: meeting._id,
    };

    if (query.before) {
      const parsedCursor = parseBeforeCursor(query.before);
      if (!parsedCursor) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "Invalid pagination cursor.",
        );
      }
      if (parsedCursor.messageId) {
        filter.$or = [
          { createdAt: { $lt: parsedCursor.date } },
          {
            createdAt: parsedCursor.date,
            messageId: { $lt: parsedCursor.messageId },
          },
        ];
      } else {
        filter.createdAt = { $lt: parsedCursor.date };
      }
    }

    const docs = await ChatMessageModel.find(filter)
      .sort({ createdAt: -1, messageId: -1 })
      .limit(query.limit + 1);

    const hasMore = docs.length > query.limit;
    const pageDesc = hasMore ? docs.slice(0, query.limit) : docs;
    const oldest = pageDesc[pageDesc.length - 1];
    const nextCursor =
      hasMore && oldest
        ? `${oldest.createdAt.toISOString()}|${oldest.messageId}`
        : null;

    const chronological = pageDesc
      .reverse()
      .map((doc) => toSafeChatMessageDto(doc, meeting.roomId));

    return {
      messages: chronological,
      nextCursor,
    };
  }
}
