import http from "node:http";
import { createApp } from "./app.js";
import { parseEnv } from "./config/env.js";
import {
  connectMongo,
  disconnectMongo,
  getMongoReadiness,
} from "./database/mongo.js";
import { ChatService } from "./modules/chat/chat.service.js";
import { MeetingService } from "./modules/meetings/meeting.service.js";
import { MeteredTurnService } from "./modules/turn/meteredTurn.service.js";
import { createRealtimeGateway } from "./realtime/socketServer.js";
import { logger } from "./utils/logger.js";

async function start(): Promise<void> {
  const env = parseEnv(process.env);

  await connectMongo(env.mongodbUri, 20000);

  const turnService = new MeteredTurnService(env);
  const meetingService = new MeetingService(env, undefined, turnService);
  const chatService = new ChatService(env.chatMaxLength);
  const app = createApp({
    env,
    getReadiness: getMongoReadiness,
    meetingService,
    chatService,
    turnService,
  });

  const httpServer = http.createServer(app);
  const { publisher } = createRealtimeGateway(httpServer, {
    allowedOrigins: env.webOrigins,
    sessionSigningSecret: env.sessionSigningSecret,
    reconnectGraceSeconds: env.reconnectGraceSeconds,
    chatService,
  });
  meetingService.setRealtimePublisher(publisher);
  chatService.setRealtimePublisher(publisher);

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(env.port, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  logger.info("API server listening", {
    port: env.port,
    nodeEnv: env.nodeEnv,
  });

  turnService.startBackgroundTasks();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info("Shutting down API server", { signal });

    try {
      turnService.stop();
      await publisher.close();
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
      await disconnectMongo();
      process.exit(0);
    } catch (err: unknown) {
      logger.error("Error during graceful shutdown", {
        errorName: err instanceof Error ? err.name : "UnknownError",
      });
      process.exit(1);
    }
  };

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

start().catch((err: unknown) => {
  const message =
    err instanceof Error ? err.message : "Server failed to start";
  logger.error("Startup failed", {
    errorName: err instanceof Error ? err.name : "StartupError",
    reason: message,
  });
  process.exit(1);
});
