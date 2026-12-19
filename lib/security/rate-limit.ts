export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  /** Seconds until the next request should be allowed (0 when allowed). */
  retryAfterSeconds?: number;
}

export const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 20;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

/** Header helper for HTTP 429 responses. */
export function rateLimitResponseHeaders(result: RateLimitResult): Record<string, string> {
  return { "Retry-After": String(Math.max(1, Math.ceil(result.retryAfterSeconds ?? 60))) };
}

export interface RateLimiter {
  consume(key: string): Promise<RateLimitResult>;
}

export interface InMemoryRateLimiterOptions {
  capacity: number;
  refillPerSecond: number;
  /** Fallback Retry-After (seconds) when refillPerSecond is 0. Default: 60. */
  windowSeconds?: number;
  now?: () => number;
  /** Bounds memory against a flood of distinct keys. Default: 10,000 buckets. */
  maxBuckets?: number;
}

// Not a precise LRU -- evicts in Map insertion order, which for this Map
// (re-`set` on an existing key doesn't move it) is closer to FIFO-by-
// first-seen. Good enough to bound memory against an unbounded flood of
// distinct keys; precision doesn't matter for that goal.
function evictOldestIfOverCapacity<K, V>(map: Map<K, V>, maxSize: number): void {
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export function createInMemoryRateLimiter({
  capacity,
  refillPerSecond,
  windowSeconds = 60,
  now = Date.now,
  maxBuckets = 10_000,
}: InMemoryRateLimiterOptions): RateLimiter {
  const buckets = new Map<string, { tokens: number; lastRefillMs: number }>();

  return {
    async consume(key: string): Promise<RateLimitResult> {
      const currentMs = now();
      const bucket = buckets.get(key) ?? { tokens: capacity, lastRefillMs: currentMs };

      const elapsedSeconds = Math.max(0, (currentMs - bucket.lastRefillMs) / 1000);
      const refreshed = Math.min(capacity, bucket.tokens + elapsedSeconds * refillPerSecond);

      const allowed = refreshed >= 1;
      const tokens = allowed ? refreshed - 1 : refreshed;

      buckets.set(key, { tokens, lastRefillMs: currentMs });
      evictOldestIfOverCapacity(buckets, maxBuckets);

      const retryAfterSeconds = allowed
        ? 0
        : refillPerSecond > 0
          ? Math.max(1, Math.ceil((1 - refreshed) / refillPerSecond))
          : windowSeconds;

      return { allowed, remaining: Math.floor(tokens), retryAfterSeconds };
    },
  };
}

type FetchFn = typeof fetch;

export interface UpstashRateLimiterOptions {
  url: string;
  token: string;
  limit: number;
  windowSeconds: number;
  fetchImpl?: FetchFn;
}

export function createUpstashRateLimiter({
  url,
  token,
  limit,
  windowSeconds,
  fetchImpl = fetch,
}: UpstashRateLimiterOptions): RateLimiter {
  return {
    async consume(key: string): Promise<RateLimitResult> {
      const redisKey = `ratelimit:${key}`;
      const response = await fetchImpl(`${url}/pipeline`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify([
          ["INCR", redisKey],
          ["EXPIRE", redisKey, String(windowSeconds), "NX"],
        ]),
      });

      if (!response.ok) {
        throw new Error(`Upstash rate limit request failed: ${response.status} ${await response.text()}`);
      }

      const body = (await response.json()) as Array<{ result: number }>;
      // Known fail-open behavior: if the Upstash pipeline response is
      // malformed or missing the expected shape, `count` defaults to 0 and
      // the request is allowed regardless of the real count. Acceptable
      // for a demo app (an outage/format-change fails open rather than
      // taking the whole app down), but worth being explicit about.
      const count = body[0]?.result ?? 0;
      const allowed = count <= limit;

      return {
        allowed,
        remaining: Math.max(0, limit - count),
        retryAfterSeconds: allowed ? 0 : windowSeconds,
      };
    },
  };
}

let cached: RateLimiter | null = null;

/**
 * Known limitation: callers key rate limiting on the `x-forwarded-for`
 * request header, which is fully attacker-controlled on a request that
 * reaches this app directly (there's no trusted reverse proxy in front of
 * a local `next dev`/`next start` process to strip or overwrite it) --
 * rotating the header defeats the limiter entirely. On this project's
 * actual deploy target, Vercel's edge network sets its own trustworthy
 * `x-forwarded-for` for traffic that reaches it externally, which is a
 * real (if partial) mitigation in production, but not something this code
 * can verify or enforce itself.
 */
export function getRateLimiter(): RateLimiter {
  if (cached) return cached;

  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  const maxRequests = positiveInteger(process.env.RATE_LIMIT_MAX_REQUESTS, DEFAULT_RATE_LIMIT_MAX_REQUESTS);
  const windowMs = positiveInteger(process.env.RATE_LIMIT_WINDOW_MS, DEFAULT_RATE_LIMIT_WINDOW_MS);
  const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));

  // Note: without Upstash Redis configured, this is an in-memory token
  // bucket -- best-effort only. On Vercel each serverless instance keeps its
  // own buckets, so the effective limit is per instance, not global. Set
  // UPSTASH_REDIS_REST_URL/TOKEN for shared limits across instances.
  cached = url && token
    ? createUpstashRateLimiter({ url, token, limit: maxRequests, windowSeconds })
    : createInMemoryRateLimiter({
        capacity: maxRequests,
        refillPerSecond: maxRequests / (windowMs / 1000),
        windowSeconds,
      });
  return cached;
}

/**
 * Consumes from the given limiter, failing open (allowing the request) if
 * the limiter itself throws -- e.g. an Upstash outage or network error.
 * Deliberate policy for this app: a rate-limiter dependency being down
 * should not take the whole app down with it. The error is logged
 * server-side so an outage is still visible in the request log.
 */
export async function consumeRateLimit(limiter: RateLimiter, key: string): Promise<RateLimitResult> {
  try {
    return await limiter.consume(key);
  } catch (error) {
    console.error("Rate limiter consume() failed; failing open for this request:", error);
    return { allowed: true, remaining: -1 };
  }
}

export function resetRateLimiterForTests(): void {
  cached = null;
}
