import type { AppEnv } from "../../config/env.js";
import { AppError } from "../../middleware/errorHandler.js";
import {
  type TurnCredentialDocument,
  TurnCredentialModel,
} from "../../models/turnCredential.model.js";
import { logger } from "../../utils/logger.js";
import {
  type IceServerConfig,
  isValidIceServerEntry,
  resolveIceServers,
  type ResolveIceServersEnv,
} from "../../utils/tokens.js";

const PROPAGATION_DELAY_MS = 120_000;
const MIN_OVERLAP_REMAINING_MS = 15 * 60_000;
const ICE_CACHE_TTL_MS = 5 * 60_000;
const RECENT_HISTORY_WINDOW_MS = 48 * 3600_000;

export type MeteredTurnEnv = ResolveIceServersEnv &
  Pick<
    AppEnv,
    | "meteredAppName"
    | "meteredSecretKey"
    | "meteredTurnTtlSeconds"
    | "meteredTurnRotateSeconds"
    | "meteredTurnLabel"
    | "meteredUsagePollSeconds"
  >;

export interface TurnCredentialUsageSummary {
  username: string;
  label: string;
  active: boolean;
  propagated: boolean;
  createdAt: string;
  rotateAt: string;
  expiresAt: string;
  usageInGB: number;
  lastUsageCheckedAt?: string;
  upstreamFound: boolean;
}

export interface TurnUsageReport {
  appName: string;
  collectedAt: string;
  accountUsage: {
    quotaInGB: number;
    usageInGB: number;
    overageInGB: number;
  };
  credentials: TurnCredentialUsageSummary[];
}

interface CachedIceEntry {
  servers: IceServerConfig[];
  cachedUntilMs: number;
}

interface MeteredCreateCredentialResponse {
  username?: unknown;
  apiKey?: unknown;
  label?: unknown;
  expiryInSeconds?: unknown;
}

/**
 * Manages Metered TURN credentials (24h auto-expiry with half-lifetime overlap
 * rotation), caches credential-scoped ICE server arrays, and polls per-credential
 * bandwidth usage via Metered v1 endpoints.
 */
export class MeteredTurnService {
  private inflightRotation: Promise<TurnCredentialDocument> | null = null;
  private readonly iceCache = new Map<string, CachedIceEntry>();
  private rotationTimer: NodeJS.Timeout | null = null;
  private usageTimer: NodeJS.Timeout | null = null;
  private readonly nowFn: () => Date;

  constructor(
    private readonly env: MeteredTurnEnv,
    private readonly fetchImpl: typeof fetch = fetch,
    nowFn: () => Date = () => new Date(),
  ) {
    this.nowFn = nowFn;
  }

  isConfigured(): boolean {
    return (
      this.env.meteredAppName.trim().length > 0 &&
      this.env.meteredSecretKey.trim().length > 0
    );
  }

  private buildUrl(
    path: string,
    query: Record<string, string>,
  ): string {
    const appName = encodeURIComponent(this.env.meteredAppName.trim());
    const url = new URL(`https://${appName}.metered.live${path}`);
    for (const [k, v] of Object.entries(query)) {
      url.searchParams.set(k, v);
    }
    return url.toString();
  }

  private async createRemoteCredential(
    now: Date,
  ): Promise<TurnCredentialDocument> {
    const ttlSeconds = this.env.meteredTurnTtlSeconds;
    const rotateSeconds = Math.min(
      this.env.meteredTurnRotateSeconds,
      Math.floor(ttlSeconds / 2),
    );
    const label = this.env.meteredTurnLabel;
    const url = this.buildUrl("/api/v1/turn/credential", {
      secretKey: this.env.meteredSecretKey,
    });

    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expiryInSeconds: ttlSeconds,
        label,
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      throw new AppError(
        502,
        "TURN_PROVIDER_ERROR",
        `Metered credential creation failed (${response.status}).`,
      );
    }

    const body = (await response.json()) as MeteredCreateCredentialResponse;
    if (
      typeof body.username !== "string" ||
      body.username.trim().length === 0 ||
      typeof body.apiKey !== "string" ||
      body.apiKey.trim().length === 0
    ) {
      throw new AppError(
        502,
        "TURN_PROVIDER_ERROR",
        "Metered credential response missing required fields.",
      );
    }

    const appliedTtl =
      typeof body.expiryInSeconds === "number" && body.expiryInSeconds >= 120
        ? body.expiryInSeconds
        : ttlSeconds;
    const expiresAt = new Date(now.getTime() + appliedTtl * 1000);
    const rotateAt = new Date(now.getTime() + rotateSeconds * 1000);
    const propagationReadyAt = new Date(now.getTime() + PROPAGATION_DELAY_MS);

    const doc = await TurnCredentialModel.create({
      appName: this.env.meteredAppName,
      username: body.username.trim(),
      apiKey: body.apiKey.trim(),
      label: typeof body.label === "string" && body.label.trim() ? body.label.trim() : label,
      expiryInSeconds: appliedTtl,
      createdAt: now,
      propagationReadyAt,
      rotateAt,
      expiresAt,
      lastUsageInGB: 0,
    });

    logger.info("Created Metered TURN credential", {
      appName: this.env.meteredAppName,
      username: doc.username,
      label: doc.label,
      expiryInSeconds: doc.expiryInSeconds,
      expiresAt: doc.expiresAt.toISOString(),
    });

    return doc;
  }

  /**
   * Ensures an active credential exists that is not past its half-lifetime
   * rotation threshold, and returns the safest propagated credential for callers.
   */
  async ensureActiveCredential(
    now: Date = this.nowFn(),
  ): Promise<TurnCredentialDocument> {
    if (!this.isConfigured()) {
      throw new AppError(
        503,
        "TURN_UNCONFIGURED",
        "Metered TURN credentials are not configured.",
      );
    }

    const appName = this.env.meteredAppName;
    const activeNonRotating = await TurnCredentialModel.findOne({
      appName,
      disabledAt: { $exists: false },
      expiresAt: { $gt: now },
      rotateAt: { $gt: now },
    }).sort({ createdAt: -1 });

    if (!activeNonRotating) {
      if (!this.inflightRotation) {
        this.inflightRotation = this.createRemoteCredential(now).finally(() => {
          this.inflightRotation = null;
        });
      }
      await this.inflightRotation;
    }

    // Prefer the newest already-propagated credential with safe overlap lifetime
    // so new callers avoid Metered's up-to-2-minute global propagation window.
    const minOverlapExpiry = new Date(now.getTime() + MIN_OVERLAP_REMAINING_MS);
    const propagated = await TurnCredentialModel.findOne({
      appName,
      disabledAt: { $exists: false },
      propagationReadyAt: { $lte: now },
      expiresAt: { $gt: minOverlapExpiry },
    }).sort({ createdAt: -1 });

    if (propagated) {
      return propagated;
    }

    const fallback = await TurnCredentialModel.findOne({
      appName,
      disabledAt: { $exists: false },
      expiresAt: { $gt: now },
    }).sort({ createdAt: -1 });

    if (!fallback) {
      throw new AppError(
        503,
        "TURN_UNAVAILABLE",
        "No active TURN credential is available.",
      );
    }
    return fallback;
  }

  private async fetchIceServersByApiKey(
    cred: TurnCredentialDocument,
    now: Date,
  ): Promise<IceServerConfig[] | null> {
    const cached = this.iceCache.get(cred.username);
    if (cached && cached.cachedUntilMs > now.getTime()) {
      return cached.servers;
    }

    const url = this.buildUrl("/api/v1/turn/credentials", {
      apiKey: cred.apiKey,
    });
    const response = await this.fetchImpl(url, {
      method: "GET",
      signal: AbortSignal.timeout(4000),
    });

    if (response.status === 401) {
      await TurnCredentialModel.updateOne(
        { _id: cred._id, disabledAt: { $exists: false } },
        { $set: { disabledAt: now } },
      );
      this.iceCache.delete(cred.username);
      return null;
    }

    if (!response.ok) {
      throw new AppError(
        502,
        "TURN_PROVIDER_ERROR",
        `Metered get credentials failed (${response.status}).`,
      );
    }

    const body = (await response.json()) as unknown;
    if (
      !Array.isArray(body) ||
      body.length === 0 ||
      !body.every(isValidIceServerEntry)
    ) {
      throw new AppError(
        502,
        "TURN_PROVIDER_ERROR",
        "Metered get credentials returned invalid ICE server array.",
      );
    }

    const maxCacheUntil = Math.min(
      now.getTime() + ICE_CACHE_TTL_MS,
      Math.max(now.getTime(), cred.expiresAt.getTime() - 60_000),
    );
    this.iceCache.set(cred.username, {
      servers: body,
      cachedUntilMs: maxCacheUntil,
    });
    return body;
  }

  /**
   * Returns ICE servers from Metered when configured (without exposing
   * METERED_SECRET_KEY), falling back safely to Cloudflare/static ICE config.
   */
  async getIceServers(now: Date = this.nowFn()): Promise<IceServerConfig[]> {
    if (!this.isConfigured()) {
      return resolveIceServers(this.env, this.fetchImpl);
    }

    try {
      const cred = await this.ensureActiveCredential(now);
      let servers = await this.fetchIceServersByApiKey(cred, now);
      if (!servers) {
        const replacement = await this.ensureActiveCredential(now);
        servers = await this.fetchIceServersByApiKey(replacement, now);
      }
      if (servers && servers.length > 0) {
        return servers;
      }
    } catch (err) {
      logger.warn("Metered TURN resolution failed; using fallback ICE config", {
        errorName: err instanceof Error ? err.name : "MeteredTurnError",
      });
    }

    return resolveIceServers(this.env, this.fetchImpl);
  }

  /**
   * Queries Metered v1 account usage and per-credential usage for all active or
   * recently expired credentials tracked by this server, persisting snapshots.
   */
  async collectUsageReport(
    now: Date = this.nowFn(),
  ): Promise<TurnUsageReport> {
    if (!this.isConfigured()) {
      throw new AppError(
        503,
        "TURN_UNCONFIGURED",
        "Metered TURN credentials are not configured.",
      );
    }

    const accountUrl = this.buildUrl("/api/v1/turn/current_usage", {
      secretKey: this.env.meteredSecretKey,
    });
    const accountRes = await this.fetchImpl(accountUrl, {
      method: "GET",
      signal: AbortSignal.timeout(5000),
    });
    if (!accountRes.ok) {
      throw new AppError(
        502,
        "TURN_PROVIDER_ERROR",
        `Metered usage check failed (${accountRes.status}).`,
      );
    }

    const accountBody = (await accountRes.json()) as {
      quotaInGB?: unknown;
      usageInGB?: unknown;
      overageInGB?: unknown;
    };

    const historyCutoff = new Date(now.getTime() - RECENT_HISTORY_WINDOW_MS);
    const docs = await TurnCredentialModel.find({
      appName: this.env.meteredAppName,
      expiresAt: { $gt: historyCutoff },
    })
      .sort({ createdAt: -1 })
      .limit(50);

    const summaries: TurnCredentialUsageSummary[] = new Array(docs.length);
    const concurrency = 3;
    let cursor = 0;

    const runWorker = async (): Promise<void> => {
      while (cursor < docs.length) {
        const index = cursor++;
        const doc = docs[index];
        if (!doc) {
          continue;
        }
        let usageInGB = doc.lastUsageInGB;
        let lastChecked = doc.lastUsageCheckedAt;
        let upstreamFound = true;

        try {
          const userUrl = this.buildUrl("/api/v1/turn/current_usage_for_user", {
            secretKey: this.env.meteredSecretKey,
            username: doc.username,
          });
          const userRes = await this.fetchImpl(userUrl, {
            method: "GET",
            signal: AbortSignal.timeout(4000),
          });
          if (userRes.ok) {
            const userBody = (await userRes.json()) as { usageInGB?: unknown };
            if (typeof userBody.usageInGB === "number") {
              usageInGB = userBody.usageInGB;
              lastChecked = now;
              await TurnCredentialModel.updateOne(
                { _id: doc._id },
                { $set: { lastUsageInGB: usageInGB, lastUsageCheckedAt: now } },
              );
            }
          } else if (userRes.status === 401) {
            upstreamFound = false;
          }
        } catch (err) {
          logger.warn("Per-credential usage check failed", {
            username: doc.username,
            errorName: err instanceof Error ? err.name : "TurnUsageError",
          });
        }

        summaries[index] = {
          username: doc.username,
          label: doc.label,
          active: !doc.disabledAt && doc.expiresAt.getTime() > now.getTime(),
          propagated: doc.propagationReadyAt.getTime() <= now.getTime(),
          createdAt: doc.createdAt.toISOString(),
          rotateAt: doc.rotateAt.toISOString(),
          expiresAt: doc.expiresAt.toISOString(),
          usageInGB,
          ...(lastChecked ? { lastUsageCheckedAt: lastChecked.toISOString() } : {}),
          upstreamFound,
        };
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, Math.max(docs.length, 1)) }, runWorker),
    );

    return {
      appName: this.env.meteredAppName,
      collectedAt: now.toISOString(),
      accountUsage: {
        quotaInGB: typeof accountBody.quotaInGB === "number" ? accountBody.quotaInGB : 0,
        usageInGB: typeof accountBody.usageInGB === "number" ? accountBody.usageInGB : 0,
        overageInGB: typeof accountBody.overageInGB === "number" ? accountBody.overageInGB : 0,
      },
      credentials: summaries.filter(Boolean),
    };
  }

  /**
   * Starts non-blocking background pre-warming, scheduled credential rotation,
   * and optional periodic usage monitoring. Safe to skip in unit tests.
   */
  startBackgroundTasks(): void {
    if (!this.isConfigured()) {
      return;
    }

    void this.ensureActiveCredential().catch((err) => {
      logger.warn("Initial Metered TURN warm-up failed", {
        errorName: err instanceof Error ? err.name : "MeteredWarmupError",
      });
    });

    const checkIntervalMs = Math.min(
      Math.max(Math.floor((this.env.meteredTurnRotateSeconds * 1000) / 4), 60_000),
      6 * 3600_000,
    );
    this.rotationTimer = setInterval(() => {
      void this.ensureActiveCredential().catch((err) => {
        logger.warn("Scheduled Metered TURN rotation failed", {
          errorName: err instanceof Error ? err.name : "MeteredRotateError",
        });
      });
    }, checkIntervalMs);
    this.rotationTimer.unref();

    if (this.env.meteredUsagePollSeconds > 0) {
      this.usageTimer = setInterval(() => {
        void this.collectUsageReport()
          .then((report) => {
            logger.info("Metered TURN usage snapshot", {
              appName: report.appName,
              quotaInGB: report.accountUsage.quotaInGB,
              usageInGB: report.accountUsage.usageInGB,
              overageInGB: report.accountUsage.overageInGB,
              trackedCredentials: report.credentials.length,
            });
          })
          .catch((err) => {
            logger.warn("Scheduled Metered TURN usage poll failed", {
              errorName: err instanceof Error ? err.name : "MeteredUsagePollError",
            });
          });
      }, this.env.meteredUsagePollSeconds * 1000);
      this.usageTimer.unref();
    }
  }

  stop(): void {
    if (this.rotationTimer) {
      clearInterval(this.rotationTimer);
      this.rotationTimer = null;
    }
    if (this.usageTimer) {
      clearInterval(this.usageTimer);
      this.usageTimer = null;
    }
    this.iceCache.clear();
  }
}
