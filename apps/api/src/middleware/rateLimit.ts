import type { NextFunction, Request, Response } from "express";
import type { SlidingWindowLimiter } from "../realtime/rateLimiter.js";

export interface RateLimitOptions {
  limiter: SlidingWindowLimiter;
  bucket: string;
  maxRequests: number;
  windowMs: number;
  keyGenerator?: (req: Request) => string;
}

export function createRateLimitMiddleware(options: RateLimitOptions) {
  return function rateLimitMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    const clientKey = options.keyGenerator
      ? options.keyGenerator(req)
      : (req.ip ?? "unknown");
    const bucketKey = `${options.bucket}:${clientKey}`;

    if (
      !options.limiter.allow(bucketKey, options.maxRequests, options.windowMs)
    ) {
      const retryAfterSec = Math.max(1, Math.ceil(options.windowMs / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error: {
          code: "RATE_LIMITED",
          message: "Too many requests. Please wait a moment and try again.",
        },
        requestId: req.requestId,
      });
      return;
    }

    next();
  };
}
