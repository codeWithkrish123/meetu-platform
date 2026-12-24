import mongoose from "mongoose";
import { logger } from "../utils/logger.js";

export type MongoReadinessState =
  | "connected"
  | "connecting"
  | "disconnecting"
  | "disconnected";

let listenersAttached = false;

function sanitizeDbError(err: unknown): {
  errorName: string;
  code?: string;
  topologyType?: string;
  causeCode?: string;
} {
  if (err && typeof err === "object") {
    const record = err as {
      name?: unknown;
      code?: unknown;
      reason?: { type?: unknown };
      cause?: { code?: unknown };
    };
    const errorName =
      typeof record.name === "string" ? record.name : "DatabaseError";
    const code =
      typeof record.code === "string" || typeof record.code === "number"
        ? String(record.code)
        : undefined;
    const topologyType =
      typeof record.reason?.type === "string" ? record.reason.type : undefined;
    const rawCauseCode = record.cause?.code;
    const causeCode =
      typeof rawCauseCode === "string" && /^[A-Z0-9_]+$/i.test(rawCauseCode)
        ? rawCauseCode
        : undefined;
    return {
      errorName,
      ...(code ? { code } : {}),
      ...(topologyType ? { topologyType } : {}),
      ...(causeCode ? { causeCode } : {}),
    };
  }
  return { errorName: "DatabaseError" };
}

function attachConnectionListeners(): void {
  if (listenersAttached) {
    return;
  }
  listenersAttached = true;

  mongoose.connection.on("connected", () => {
    logger.info("MongoDB connected");
  });

  mongoose.connection.on("disconnected", () => {
    logger.warn("MongoDB disconnected");
  });

  mongoose.connection.on("error", (err: unknown) => {
    // Never log connection strings, credentials, or raw driver errors.
    logger.error("MongoDB connection error", sanitizeDbError(err));
  });
}

export async function connectMongo(
  mongodbUri: string,
  timeoutMs = 5000,
): Promise<void> {
  mongoose.set("strictQuery", true);
  attachConnectionListeners();

  try {
    await mongoose.connect(mongodbUri.trim(), {
      serverSelectionTimeoutMS: timeoutMs,
      connectTimeoutMS: timeoutMs,
      autoSelectFamily: false,
      autoIndex: process.env.NODE_ENV !== "production",
    });
  } catch (err: unknown) {
    const info = sanitizeDbError(err);
    const details = [
      `${info.errorName}${info.code ? `:${info.code}` : ""}`,
      info.topologyType,
      info.causeCode,
    ]
      .filter(Boolean)
      .join(", ");
    const wrapped = new Error(`MongoDB connection failed (${details})`);
    wrapped.name = "MongoConnectionError";
    throw wrapped;
  }
}

export async function disconnectMongo(): Promise<void> {
  if (mongoose.connection.readyState === 0) {
    return;
  }
  await mongoose.disconnect();
}

export function getMongoReadiness(): {
  ready: boolean;
  state: MongoReadinessState;
} {
  switch (mongoose.connection.readyState) {
    case 1:
      return { ready: true, state: "connected" };
    case 2:
      return { ready: false, state: "connecting" };
    case 3:
      return { ready: false, state: "disconnecting" };
    default:
      return { ready: false, state: "disconnected" };
  }
}
