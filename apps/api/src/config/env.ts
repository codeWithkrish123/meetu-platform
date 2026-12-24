import { z } from "zod";

function parseOriginList(raw: string): string[] | null {
  const items = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (items.length === 0) {
    return null;
  }
  const origins: string[] = [];
  for (const item of items) {
    if (item === "*") {
      return null;
    }
    try {
      const url = new URL(item);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        return null;
      }
      if (url.pathname !== "/" || url.search.length > 0 || url.hash.length > 0) {
        return null;
      }
      origins.push(url.origin);
    } catch {
      return null;
    }
  }
  return Array.from(new Set(origins));
}

const rawEnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  WEB_ORIGIN: z
    .string()
    .min(1)
    .refine((value) => parseOriginList(value) !== null, {
      message: "must be one or more exact http/https origins (no wildcard or path)",
    }),
  PUBLIC_API_URL: z
    .string()
    .url()
    .refine(
      (value) => value.startsWith("http://") || value.startsWith("https://"),
      { message: "must use http or https scheme" },
    ),
  MONGODB_URI: z
    .string()
    .min(1)
    .refine(
      (value) =>
        value.startsWith("mongodb://") || value.startsWith("mongodb+srv://"),
      { message: "must use mongodb:// or mongodb+srv:// scheme" },
    ),
  SESSION_SIGNING_SECRET: z.string().min(16, "must be at least 16 characters"),
  TOKEN_HASH_PEPPER: z.string().min(16, "must be at least 16 characters"),
  STUN_URLS: z.string().optional().default(""),
  TURN_URL: z.string().optional().default(""),
  TURN_USERNAME: z.string().optional().default(""),
  TURN_CREDENTIAL: z.string().optional().default(""),
  CLOUDFLARE_TURN_KEY_ID: z.string().optional().default(""),
  CLOUDFLARE_TURN_API_TOKEN: z.string().optional().default(""),
  CLOUDFLARE_TURN_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(86400)
    .default(3600),
  METERED_APP_NAME: z
    .string()
    .trim()
    .optional()
    .default("")
    .refine((value) => value.length === 0 || /^[a-z0-9-]+$/i.test(value), {
      message: "must be a valid Metered app subdomain label",
    }),
  METERED_SECRET_KEY: z.string().trim().optional().default(""),
  METERED_TURN_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(120)
    .max(604800)
    .default(86400),
  METERED_TURN_ROTATE_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(302400)
    .default(43200),
  METERED_TURN_LABEL: z.string().trim().max(64).default("meetu-turn"),
  METERED_USAGE_POLL_SECONDS: z.coerce
    .number()
    .int()
    .min(0)
    .max(86400)
    .default(3600),
  TURN_MONITOR_TOKEN: z.string().trim().optional().default(""),
  INVITE_TTL_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  ROOM_MAX_PARTICIPANTS: z.coerce.number().int().refine((n) => n === 2, {
    message: "MVP supports exactly 2 participants",
  }).default(2),
  RECONNECT_GRACE_SECONDS: z.coerce.number().int().min(5).max(300).default(45),
  CHAT_MAX_LENGTH: z.coerce.number().int().min(100).max(10000).default(2000),
});

export interface AppEnv {
  nodeEnv: "development" | "test" | "production";
  port: number;
  webOrigins: string[];
  publicApiUrl: string;
  mongodbUri: string;
  sessionSigningSecret: string;
  tokenHashPepper: string;
  stunUrls: string[];
  turnUrl: string;
  turnUsername: string;
  turnCredential: string;
  cloudflareTurnKeyId: string;
  cloudflareTurnApiToken: string;
  cloudflareTurnTtlSeconds: number;
  meteredAppName: string;
  meteredSecretKey: string;
  meteredTurnTtlSeconds: number;
  meteredTurnRotateSeconds: number;
  meteredTurnLabel: string;
  meteredUsagePollSeconds: number;
  turnMonitorToken: string;
  inviteTtlMinutes: number;
  roomMaxParticipants: 2;
  reconnectGraceSeconds: number;
  chatMaxLength: number;
}

export class EnvValidationError extends Error {
  public readonly fields: string[];

  constructor(fields: string[], summary: string) {
    super(summary);
    this.name = "EnvValidationError";
    this.fields = fields;
  }
}

export function parseEnv(
  source: NodeJS.ProcessEnv = process.env,
): AppEnv {
  const result = rawEnvSchema.safeParse(source);
  if (!result.success) {
    const fields = Array.from(
      new Set(
        result.error.issues.map((issue) =>
          issue.path.length > 0 ? issue.path.join(".") : "env",
        ),
      ),
    );
    // Never include raw input values in validation messages (secrets/URIs).
    const summary = `Invalid environment configuration: ${result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"} (${issue.message})`)
      .join("; ")}`;
    throw new EnvValidationError(fields, summary);
  }

  const parsed = result.data;
  const prodIssues: string[] = [];

  if (parsed.NODE_ENV === "production") {
    if (
      parsed.SESSION_SIGNING_SECRET.length < 32 ||
      parsed.SESSION_SIGNING_SECRET.startsWith("replace-with-")
    ) {
      prodIssues.push("SESSION_SIGNING_SECRET (must be a 32+ char non-placeholder secret in production)");
    }
    if (
      parsed.TOKEN_HASH_PEPPER.length < 32 ||
      parsed.TOKEN_HASH_PEPPER.startsWith("replace-with-")
    ) {
      prodIssues.push("TOKEN_HASH_PEPPER (must be a 32+ char non-placeholder secret in production)");
    }
    if (parsed.MONGODB_URI.includes("replace-with-")) {
      prodIssues.push("MONGODB_URI (must not contain placeholder credentials in production)");
    }
  }

  if (parsed.METERED_SECRET_KEY.length > 0 && parsed.METERED_APP_NAME.length === 0) {
    prodIssues.push("METERED_APP_NAME (required when METERED_SECRET_KEY is configured)");
  }
  if (
    parsed.METERED_TURN_ROTATE_SECONDS >
    Math.floor(parsed.METERED_TURN_TTL_SECONDS / 2)
  ) {
    prodIssues.push(
      "METERED_TURN_ROTATE_SECONDS (must be at most half of METERED_TURN_TTL_SECONDS)",
    );
  }

  if (prodIssues.length > 0) {
    const fields = prodIssues.map((item) => item.split(" ")[0] ?? "env");
    throw new EnvValidationError(
      fields,
      `Invalid environment configuration: ${prodIssues.join("; ")}`,
    );
  }

  const webOrigins = parseOriginList(parsed.WEB_ORIGIN);
  if (!webOrigins) {
    throw new EnvValidationError(
      ["WEB_ORIGIN"],
      "Invalid environment configuration: WEB_ORIGIN (must be valid exact origins)",
    );
  }

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    webOrigins,
    publicApiUrl: parsed.PUBLIC_API_URL,
    mongodbUri: parsed.MONGODB_URI,
    sessionSigningSecret: parsed.SESSION_SIGNING_SECRET,
    tokenHashPepper: parsed.TOKEN_HASH_PEPPER,
    stunUrls: parsed.STUN_URLS.split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
    turnUrl: parsed.TURN_URL.trim(),
    turnUsername: parsed.TURN_USERNAME.trim(),
    turnCredential: parsed.TURN_CREDENTIAL.trim(),
    cloudflareTurnKeyId: parsed.CLOUDFLARE_TURN_KEY_ID.trim(),
    cloudflareTurnApiToken: parsed.CLOUDFLARE_TURN_API_TOKEN.trim(),
    cloudflareTurnTtlSeconds: parsed.CLOUDFLARE_TURN_TTL_SECONDS,
    meteredAppName: parsed.METERED_APP_NAME.trim().toLowerCase(),
    meteredSecretKey: parsed.METERED_SECRET_KEY.trim(),
    meteredTurnTtlSeconds: parsed.METERED_TURN_TTL_SECONDS,
    meteredTurnRotateSeconds: parsed.METERED_TURN_ROTATE_SECONDS,
    meteredTurnLabel: parsed.METERED_TURN_LABEL.trim() || "meetu-turn",
    meteredUsagePollSeconds: parsed.METERED_USAGE_POLL_SECONDS,
    turnMonitorToken: parsed.TURN_MONITOR_TOKEN.trim(),
    inviteTtlMinutes: parsed.INVITE_TTL_MINUTES,
    roomMaxParticipants: 2,
    reconnectGraceSeconds: parsed.RECONNECT_GRACE_SECONDS,
    chatMaxLength: parsed.CHAT_MAX_LENGTH,
  };
}
