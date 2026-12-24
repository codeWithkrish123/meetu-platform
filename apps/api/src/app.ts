import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { AppEnv } from "./config/env.js";
import type { MongoReadinessState } from "./database/mongo.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { requestIdMiddleware } from "./middleware/requestId.js";
import {
  createMeetingRouter,
  type MeetingRateLimitConfig,
} from "./modules/meetings/meeting.routes.js";
import type { ChatService } from "./modules/chat/chat.service.js";
import type { MeetingService } from "./modules/meetings/meeting.service.js";
import type { MeteredTurnService } from "./modules/turn/meteredTurn.service.js";
import { createTurnRouter } from "./modules/turn/turn.routes.js";

export interface AppDependencies {
  env: Pick<AppEnv, "webOrigins"> &
    Partial<Pick<AppEnv, "nodeEnv" | "turnMonitorToken" | "meteredSecretKey">>;
  getReadiness: () => { ready: boolean; state: MongoReadinessState };
  meetingService?: MeetingService;
  chatService?: ChatService;
  turnService?: MeteredTurnService;
  rateLimits?: MeetingRateLimitConfig;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();
  const allowedOrigins = new Set(deps.env.webOrigins);

  app.disable("x-powered-by");
  if (deps.env.nodeEnv === "production") {
    // Render sits behind a reverse proxy; trust 1 hop so req.ip reflects client IP.
    app.set("trust proxy", 1);
  }
  app.use(
    helmet({
      referrerPolicy: { policy: "no-referrer" },
      crossOriginResourcePolicy: { policy: "cross-origin" },
    }),
  );
  app.use(
    cors({
      origin: (origin, callback) => {
        // Non-browser clients (health checks, curl) omit Origin.
        if (!origin || allowedOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "X-Request-Id"],
      exposedHeaders: ["X-Request-Id"],
    }),
  );
  app.use(express.json({ limit: "64kb" }));
  app.use(requestIdMiddleware);

  // Liveness probe: exposes no environment variables, URIs, or secrets.
  app.get("/api/v1/health", (req, res) => {
    res.status(200).json({
      data: {
        status: "ok",
      },
      requestId: req.requestId,
    });
  });

  // Readiness probe: verifies MongoDB connection state without leaking details.
  app.get("/api/v1/ready", (req, res) => {
    const readiness = deps.getReadiness();
    if (!readiness.ready) {
      res.status(503).json({
        error: {
          code: "DATABASE_UNAVAILABLE",
          message: "Database is not ready.",
        },
        requestId: req.requestId,
      });
      return;
    }

    res.status(200).json({
      data: {
        status: "ready",
        database: readiness.state,
      },
      requestId: req.requestId,
    });
  });

  if (deps.meetingService) {
    app.use(
      "/api/v1/meetings",
      createMeetingRouter(deps.meetingService, deps.chatService, deps.rateLimits),
    );
  }

  if (deps.turnService) {
    app.use(
      "/api/v1/turn",
      createTurnRouter({
        turnService: deps.turnService,
        monitorToken: deps.env.turnMonitorToken,
        meteredSecretKey: deps.env.meteredSecretKey,
      }),
    );
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
