import type { NextFunction, Request, Response } from "express";
import { AppError } from "../middleware/errorHandler.js";
import type { MeetingService } from "../modules/meetings/meeting.service.js";
import { roomIdParamsSchema } from "../modules/meetings/meeting.schemas.js";

function extractBearerToken(req: Request): string | null {
  const header = req.header("authorization");
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

export function createRequireMeetingParticipant(
  meetingService: MeetingService,
) {
  return async function requireMeetingParticipant(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    const parsedParams = roomIdParamsSchema.safeParse(req.params);
    if (!parsedParams.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid roomId parameter.");
    }

    const token = extractBearerToken(req);
    if (!token) {
      throw new AppError(
        401,
        "UNAUTHORIZED",
        "Missing bearer participant session token.",
      );
    }

    const { meeting, participant } = await meetingService.authenticateSession(
      parsedParams.data.roomId,
      token,
    );
    req.meetingDoc = meeting;
    req.participantDoc = participant;
    next();
  };
}
