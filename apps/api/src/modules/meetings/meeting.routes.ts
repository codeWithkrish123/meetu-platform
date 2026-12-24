import { Router, type Request, type Response } from "express";
import { createRequireMeetingParticipant } from "../../middleware/meetingAuth.js";
import { createRateLimitMiddleware } from "../../middleware/rateLimit.js";
import { SlidingWindowLimiter } from "../../realtime/rateLimiter.js";
import { parseOrThrow } from "../../utils/validation.js";
import { createChatRouter } from "../chat/chat.routes.js";
import type { ChatService } from "../chat/chat.service.js";
import {
  createMeetingBodySchema,
  joinMeetingBodySchema,
  roomIdParamsSchema,
} from "./meeting.schemas.js";
import type { MeetingService } from "./meeting.service.js";

export interface MeetingRateLimitConfig {
  createMaxPerMin?: number;
  joinMaxPerMin?: number;
  messageMaxPer10s?: number;
}

export function createMeetingRouter(
  meetingService: MeetingService,
  chatService?: ChatService,
  rateLimits?: MeetingRateLimitConfig,
): Router {
  const router = Router();
  const requireParticipant = createRequireMeetingParticipant(meetingService);
  const limiter = new SlidingWindowLimiter();

  const createLimiter = createRateLimitMiddleware({
    limiter,
    bucket: "rest:create",
    maxRequests: rateLimits?.createMaxPerMin ?? 30,
    windowMs: 60_000,
  });

  const joinLimiter = createRateLimitMiddleware({
    limiter,
    bucket: "rest:join",
    maxRequests: rateLimits?.joinMaxPerMin ?? 40,
    windowMs: 60_000,
    keyGenerator: (req) =>
      `${req.ip ?? "unknown"}:${String(req.params.roomId ?? "")}`,
  });

  const chatWriteLimiter = createRateLimitMiddleware({
    limiter,
    bucket: "rest:chat",
    maxRequests: rateLimits?.messageMaxPer10s ?? 30,
    windowMs: 10_000,
    keyGenerator: (req) =>
      req.participantDoc?.participantId ?? req.ip ?? "unknown",
  });

  router.post("/", createLimiter, async (req: Request, res: Response) => {
    const body = parseOrThrow(createMeetingBodySchema, req.body ?? {});
    const data = await meetingService.createMeeting(body);
    res.status(201).json({
      data,
      requestId: req.requestId,
    });
  });

  router.get("/:roomId", async (req: Request, res: Response) => {
    const { roomId } = parseOrThrow(roomIdParamsSchema, req.params);
    const meeting = await meetingService.getMeetingMetadata(roomId);
    res.status(200).json({
      data: { meeting },
      requestId: req.requestId,
    });
  });

  router.post("/:roomId/join", joinLimiter, async (req: Request, res: Response) => {
    const { roomId } = parseOrThrow(roomIdParamsSchema, req.params);
    const body = parseOrThrow(joinMeetingBodySchema, req.body ?? {});
    const data = await meetingService.joinMeeting(roomId, body);
    res.status(200).json({
      data,
      requestId: req.requestId,
    });
  });

  router.post(
    "/:roomId/leave",
    requireParticipant,
    async (req: Request, res: Response) => {
      const data = await meetingService.leaveMeeting(
        req.meetingDoc!,
        req.participantDoc!,
      );
      res.status(200).json({
        data,
        requestId: req.requestId,
      });
    },
  );

  router.post(
    "/:roomId/end",
    requireParticipant,
    async (req: Request, res: Response) => {
      const data = await meetingService.endMeeting(
        req.meetingDoc!,
        req.participantDoc!,
      );
      res.status(200).json({
        data,
        requestId: req.requestId,
      });
    },
  );

  router.get(
    "/:roomId/participants",
    requireParticipant,
    async (req: Request, res: Response) => {
      const data = await meetingService.listParticipants(req.meetingDoc!);
      res.status(200).json({
        data,
        requestId: req.requestId,
      });
    },
  );

  router.get(
    "/:roomId/ice-servers",
    requireParticipant,
    async (req: Request, res: Response) => {
      const iceServers = await meetingService.getIceServers();
      res.status(200).json({
        data: { iceServers },
        requestId: req.requestId,
      });
    },
  );

  if (chatService) {
    router.use(
      "/:roomId/messages",
      requireParticipant,
      (req, res, next) => {
        if (req.method === "POST") {
          chatWriteLimiter(req, res, next);
          return;
        }
        next();
      },
      createChatRouter(chatService),
    );
  }

  return router;
}
