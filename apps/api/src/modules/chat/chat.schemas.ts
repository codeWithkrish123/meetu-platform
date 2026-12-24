import { z } from "zod";

export const messageIdSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, "Invalid messageId format");

export function createSendChatBodySchema(maxLength: number) {
  return z.object({
    messageId: messageIdSchema,
    text: z
      .string()
      .trim()
      .min(1, "Message text cannot be empty")
      .max(maxLength, `Message text must be at most ${maxLength} characters`),
  });
}

export const getChatHistoryQuerySchema = z.object({
  before: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export interface SendChatInput {
  messageId: string;
  text: string;
}

export interface GetChatHistoryQuery {
  before?: string;
  limit: number;
}
