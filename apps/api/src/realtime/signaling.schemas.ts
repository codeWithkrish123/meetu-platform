import { z } from "zod";

const identifierSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{8,64}$/);

export const roomJoinPayloadSchema = z
  .object({
    roomId: identifierSchema.optional(),
  })
  .strict()
  .optional();

export const participantStatePayloadSchema = z
  .object({
    roomId: identifierSchema,
    audioEnabled: z.boolean(),
    videoEnabled: z.boolean(),
  })
  .strict();

export const webrtcOfferPayloadSchema = z
  .object({
    roomId: identifierSchema,
    targetParticipantId: identifierSchema,
    negotiationId: z.string().trim().min(1).max(64),
    description: z
      .object({
        type: z.literal("offer"),
        sdp: z.string().min(1).max(65536),
      })
      .strict(),
  })
  .strict();

export const webrtcAnswerPayloadSchema = z
  .object({
    roomId: identifierSchema,
    targetParticipantId: identifierSchema,
    negotiationId: z.string().trim().min(1).max(64),
    description: z
      .object({
        type: z.literal("answer"),
        sdp: z.string().min(1).max(65536),
      })
      .strict(),
  })
  .strict();

export const webrtcIceCandidatePayloadSchema = z
  .object({
    roomId: identifierSchema,
    targetParticipantId: identifierSchema,
    candidate: z
      .object({
        candidate: z.string().max(4096),
        sdpMid: z.string().max(64).nullable().optional(),
        sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional(),
        usernameFragment: z.string().max(256).nullable().optional(),
      })
      .strict(),
  })
  .strict();

export const chatSendSocketPayloadSchema = z
  .object({
    roomId: identifierSchema,
    messageId: identifierSchema,
    text: z.string().trim().min(1).max(10000),
  })
  .strict();

export interface SocketErrorBody {
  code: string;
  message: string;
}

export type SocketAckResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: SocketErrorBody; requestId: string };
