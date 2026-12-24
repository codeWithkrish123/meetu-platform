import type { NextFunction, Request, Response } from "express";
import { logger } from "../utils/logger.js";

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: {
      code: "NOT_FOUND",
      message: "The requested resource was not found.",
    },
    requestId: req.requestId,
  });
}

const MONGO_UNAVAILABLE_ERROR_NAMES = new Set([
  "MongoNetworkError",
  "MongoServerSelectionError",
  "MongoWaitQueueTimeoutError",
  "MongoNotConnectedError",
  "MongoTopologyClosedError",
  "MongooseServerSelectionError",
  "MongoConnectionError",
]);

function isMongoUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const name = (err as { name?: unknown }).name;
  return typeof name === "string" && MONGO_UNAVAILABLE_ERROR_NAMES.has(name);
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
      },
      requestId: req.requestId,
    });
    return;
  }

  // Handle malformed JSON bodies safely without exposing parser internals.
  if (
    err &&
    typeof err === "object" &&
    "type" in err &&
    (err as { type?: unknown }).type === "entity.parse.failed"
  ) {
    res.status(400).json({
      error: {
        code: "INVALID_JSON",
        message: "Request body contains invalid JSON.",
      },
      requestId: req.requestId,
    });
    return;
  }

  const errorName =
    err instanceof Error ? err.name : typeof err === "string" ? "StringError" : "UnknownError";

  if (isMongoUnavailableError(err)) {
    logger.error("Database unavailable during request", {
      requestId: req.requestId,
      method: req.method,
      path: req.path,
      errorName,
    });
    res.status(503).json({
      error: {
        code: "DATABASE_UNAVAILABLE",
        message: "Database is temporarily unavailable. Please try again.",
      },
      requestId: req.requestId,
    });
    return;
  }

  logger.error("Unhandled request error", {
    requestId: req.requestId,
    method: req.method,
    path: req.path,
    errorName,
  });

  res.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred.",
    },
    requestId: req.requestId,
  });
}
