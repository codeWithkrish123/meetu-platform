import crypto from "node:crypto";
import type { AppEnv } from "../config/env.js";
import { logger } from "./logger.js";

export type MeetingRole = "HOST" | "GUEST";

export interface SocketTokenPayload {
  roomId: string;
  participantId: string;
  role: MeetingRole;
  iat: number;
  exp: number;
  jti: string;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export function generateRoomId(): string {
  return crypto.randomBytes(16).toString("base64url");
}

export function generateParticipantId(): string {
  return `pt_${crypto.randomBytes(12).toString("base64url")}`;
}

export function generateCapabilityToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashCapabilityToken(rawToken: string, pepper: string): string {
  return crypto.createHmac("sha256", pepper).update(rawToken).digest("hex");
}

export function verifyCapabilityToken(
  rawToken: string,
  expectedHash: string,
  pepper: string,
): boolean {
  if (!rawToken || !expectedHash) {
    return false;
  }
  const actualHex = hashCapabilityToken(rawToken, pepper);
  const actualBuf = Buffer.from(actualHex, "hex");
  const expectedBuf = Buffer.from(expectedHash, "hex");
  if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function signSocketToken(
  claims: { roomId: string; participantId: string; role: MeetingRole },
  signingSecret: string,
  ttlSeconds = 300,
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: SocketTokenPayload = {
    roomId: claims.roomId,
    participantId: claims.participantId,
    role: claims.role,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
    jti: crypto.randomUUID(),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signature = crypto
    .createHmac("sha256", signingSecret)
    .update(encodedPayload)
    .digest("base64url");
  return `${encodedPayload}.${signature}`;
}

export function verifySocketToken(
  token: string,
  signingSecret: string,
): SocketTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) {
    return null;
  }

  const expectedSig = crypto
    .createHmac("sha256", signingSecret)
    .update(encodedPayload)
    .digest("base64url");

  const actualBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return null;
  }
  if (!crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    ) as Partial<SocketTokenPayload>;
    if (
      typeof parsed.roomId !== "string" ||
      typeof parsed.participantId !== "string" ||
      (parsed.role !== "HOST" && parsed.role !== "GUEST") ||
      typeof parsed.exp !== "number" ||
      typeof parsed.iat !== "number" ||
      typeof parsed.jti !== "string"
    ) {
      return null;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) {
      return null;
    }
    return parsed as SocketTokenPayload;
  } catch {
    return null;
  }
}

export function buildIceServers(
  env: Pick<AppEnv, "stunUrls" | "turnUrl" | "turnUsername" | "turnCredential">,
): IceServerConfig[] {
  const servers: IceServerConfig[] = [];
  if (env.stunUrls.length > 0) {
    servers.push({ urls: env.stunUrls });
  }
  if (env.turnUrl.length > 0) {
    const turnEntry: IceServerConfig = { urls: env.turnUrl };
    if (env.turnUsername.length > 0) {
      turnEntry.username = env.turnUsername;
    }
    if (env.turnCredential.length > 0) {
      turnEntry.credential = env.turnCredential;
    }
    servers.push(turnEntry);
  }
  return servers;
}

export function isValidIceServerEntry(entry: unknown): entry is IceServerConfig {
  if (!entry || typeof entry !== "object") {
    return false;
  }
  const record = entry as Record<string, unknown>;
  const validUrls =
    typeof record.urls === "string" ||
    (Array.isArray(record.urls) &&
      record.urls.length > 0 &&
      record.urls.every((u) => typeof u === "string"));
  if (!validUrls) {
    return false;
  }
  if (
    record.username !== undefined &&
    typeof record.username !== "string"
  ) {
    return false;
  }
  if (
    record.credential !== undefined &&
    typeof record.credential !== "string"
  ) {
    return false;
  }
  return true;
}

export type ResolveIceServersEnv = Pick<
  AppEnv,
  "stunUrls" | "turnUrl" | "turnUsername" | "turnCredential"
> &
  Partial<
    Pick<
      AppEnv,
      | "cloudflareTurnKeyId"
      | "cloudflareTurnApiToken"
      | "cloudflareTurnTtlSeconds"
    >
  >;

/**
 * Resolves WebRTC ICE servers for a joining participant. Uses Cloudflare
 * Realtime TURN ephemeral credentials when configured, falling back safely to
 * static STUN_URLS / TURN_* config if unavailable.
 */
export async function resolveIceServers(
  env: ResolveIceServersEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<IceServerConfig[]> {
  const keyId = env.cloudflareTurnKeyId?.trim() ?? "";
  const apiToken = env.cloudflareTurnApiToken?.trim() ?? "";
  if (!keyId || !apiToken) {
    return buildIceServers(env);
  }

  const ttl = env.cloudflareTurnTtlSeconds ?? 3600;
  try {
    const response = await fetchImpl(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl }),
        signal: AbortSignal.timeout(3000),
      },
    );

    if (!response.ok) {
      logger.warn("Cloudflare TURN credential request failed; using fallback ICE config", {
        status: response.status,
      });
      return buildIceServers(env);
    }

    const body = (await response.json()) as { iceServers?: unknown };
    if (
      !Array.isArray(body.iceServers) ||
      body.iceServers.length === 0 ||
      !body.iceServers.every(isValidIceServerEntry)
    ) {
      logger.warn("Cloudflare TURN response shape invalid; using fallback ICE config");
      return buildIceServers(env);
    }

    return body.iceServers;
  } catch (err) {
    logger.warn("Cloudflare TURN request errored; using fallback ICE config", {
      errorName: err instanceof Error ? err.name : "TurnFetchError",
    });
    return buildIceServers(env);
  }
}
