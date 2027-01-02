import dbConnect from "@/lib/db";
import RateLimit from "@/models/RateLimit";
import { checkRateLimit } from "@/lib/security";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface SharedRateLimitStore {
  incrementBucket(bucketKey: string, expiresAt: Date): Promise<number>;
}

const MAX_LOCAL_BLOCK_ENTRIES = 5000;

function pruneExpiredBlocks(map: Map<string, number>, now: number) {
  if (map.size <= MAX_LOCAL_BLOCK_ENTRIES) return;
  for (const [k, resetAt] of map.entries()) {
    if (resetAt <= now) {
      map.delete(k);
    }
  }
}

/**
 * Pure shared fixed-window limiter with an optional per-instance blocked-bucket
 * cache (cuts DB ops to zero for already-blocked floods on warm instances).
 * Extracted so multi-instance behavior can be tested deterministically.
 */
export async function runSharedRateLimit(params: {
  store: SharedRateLimitStore;
  localBlocked: Map<string, number>;
  key: string;
  maxRequests: number;
  windowMs: number;
  now?: number;
}): Promise<RateLimitResult> {
  const { store, localBlocked, key, maxRequests, windowMs } = params;
  const now = params.now ?? Date.now();
  const safeWindowMs = Math.max(1000, windowMs);
  const windowId = Math.floor(now / safeWindowMs);
  const resetAt = (windowId + 1) * safeWindowMs;
  const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
  const bucketKey = `${key}:${windowId}`;

  pruneExpiredBlocks(localBlocked, now);
  const blockedUntil = localBlocked.get(bucketKey);
  if (blockedUntil && blockedUntil > now) {
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  const count = await store.incrementBucket(bucketKey, new Date(resetAt));
  if (count > maxRequests) {
    localBlocked.set(bucketKey, resetAt);
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - count),
    retryAfterSeconds,
  };
}

const instanceBlockedBuckets = new Map<string, number>();

const mongoRateLimitStore: SharedRateLimitStore = {
  async incrementBucket(bucketKey: string, expiresAt: Date): Promise<number> {
    await dbConnect();
    try {
      const doc = await RateLimit.findOneAndUpdate(
        { key: bucketKey },
        {
          $inc: { count: 1 },
          $setOnInsert: { expiresAt },
        },
        { upsert: true, returnDocument: "after" },
      )
        .select("count")
        .lean();
      return typeof doc?.count === "number" ? doc.count : 1;
    } catch (error: unknown) {
      // Handle rare first-insert race across concurrent serverless instances
      const mongoErr = error as { code?: number };
      if (mongoErr?.code === 11000) {
        const retried = await RateLimit.findOneAndUpdate(
          { key: bucketKey },
          { $inc: { count: 1 } },
          { returnDocument: "after" },
        )
          .select("count")
          .lean();
        return typeof retried?.count === "number" ? retried.count : 1;
      }
      throw error;
    }
  },
};

/**
 * Shared MongoDB-backed fixed-window rate limiter enforced globally across
 * all Vercel serverless instances (with zero external services required).
 * Falls back to per-instance in-memory limiting during CI builds or transient DB outages.
 */
export async function checkSharedRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
): Promise<RateLimitResult> {
  if (process.env.SKIP_DB_STATIC_PARAMS === "true") {
    return checkRateLimit(key, maxRequests, windowMs);
  }

  try {
    return await runSharedRateLimit({
      store: mongoRateLimitStore,
      localBlocked: instanceBlockedBuckets,
      key,
      maxRequests,
      windowMs,
    });
  } catch (error) {
    console.error("Shared rate limiter fell back to in-memory store:", error);
    return checkRateLimit(key, maxRequests, windowMs);
  }
}
