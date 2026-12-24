import { Router, type Request, type Response } from "express";
import { parseOrThrow } from "../../utils/validation.js";
import {
  createSendChatBodySchema,
  getChatHistoryQuerySchema,
} from "./chat.schemas.js";
import type { ChatService } from "./chat.service.js";

export function createChatRouter(chatService: ChatService): Router {
  const router = Router({ mergeParams: true });
  const sendChatBodySchema = createSendChatBodySchema(chatService.getMaxLength());

  router.get("/", async (req: Request, res: Response) => {
    const query = parseOrThrow(getChatHistoryQuerySchema, req.query);
    const data = await chatService.getHistory(req.meetingDoc!, query);
    res.status(200).json({
      data,
      requestId: req.requestId,
    });
  });

  router.post("/", async (req: Request, res: Response) => {
    const body = parseOrThrow(sendChatBodySchema, req.body ?? {});
    const result = await chatService.sendMessage(
      req.meetingDoc!,
      req.participantDoc!,
      body,
    );
    res.status(result.duplicate ? 200 : 201).json({
      data: { message: result.message },
      requestId: req.requestId,
    });
  });

  return router;
}
