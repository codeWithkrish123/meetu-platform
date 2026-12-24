import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const inbound = req.header("x-request-id");
  const requestId =
    inbound && SAFE_REQUEST_ID.test(inbound)
      ? inbound
      : `req_${crypto.randomUUID()}`;

  req.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);
  next();
}
