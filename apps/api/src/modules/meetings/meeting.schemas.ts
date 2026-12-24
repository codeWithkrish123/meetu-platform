import { z } from "zod";

export const roomIdParamsSchema = z.object({
  roomId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{12,64}$/, "Invalid roomId format"),
});

export const createMeetingBodySchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title must not be empty")
    .max(120, "Title must be at most 120 characters")
    .optional(),
  hostDisplayName: z
    .string()
    .trim()
    .min(1, "Display name must not be empty")
    .max(60, "Display name must be at most 60 characters")
    .optional(),
});

export const joinMeetingBodySchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("host"),
    hostToken: z.string().trim().min(16).max(256),
    displayName: z
      .string()
      .trim()
      .min(1, "Display name must not be empty")
      .max(60, "Display name must be at most 60 characters")
      .optional(),
  }),
  z.object({
    mode: z.literal("guest"),
    inviteToken: z.string().trim().min(16).max(256),
    displayName: z
      .string()
      .trim()
      .min(1, "Display name is required")
      .max(60, "Display name must be at most 60 characters"),
  }),
  z.object({
    mode: z.literal("reconnect"),
    participantSessionToken: z.string().trim().min(16).max(256),
  }),
]);

export type CreateMeetingInput = z.infer<typeof createMeetingBodySchema>;
export type JoinMeetingInput = z.infer<typeof joinMeetingBodySchema>;
