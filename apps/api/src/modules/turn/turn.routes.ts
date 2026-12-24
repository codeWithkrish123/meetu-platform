import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import { AppError } from "../../middleware/errorHandler.js";
import type { MeteredTurnService } from "./meteredTurn.service.js";

export interface TurnRouterOptions {
  turnService: MeteredTurnService;
  monitorToken?: string;
  meteredSecretKey?: string;
}

function extractBearerToken(req: Request): string | null {
  const header = req.header("authorization");
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

function timingSafeTokenEqual(provided: string, expected: string): boolean {
  const providedDigest = crypto.createHash("sha256").update(provided).digest();
  const expectedDigest = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

export function createTurnRouter(options: TurnRouterOptions): Router {
  const router = Router();

  router.get("/usage", async (req: Request, res: Response) => {
    const expectedToken =
      options.monitorToken?.trim() || options.meteredSecretKey?.trim() || "";
    if (!expectedToken) {
      throw new AppError(
        503,
        "TURN_UNCONFIGURED",
        "TURN usage monitoring is not configured.",
      );
    }

    const provided = extractBearerToken(req);
    if (!provided || !timingSafeTokenEqual(provided, expectedToken)) {
      throw new AppError(
        401,
        "UNAUTHORIZED",
        "Valid bearer monitor token required.",
      );
    }

    const report = await options.turnService.collectUsageReport();
    res.status(200).json({
      data: report,
      requestId: req.requestId,
    });
  });

  return router;
}
