import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  consumeRateLimit,
  createInMemoryRateLimiter,
  createUpstashRateLimiter,
  getRateLimiter,
  rateLimitResponseHeaders,
  resetRateLimiterForTests,
  type RateLimiter,
} from "@/lib/security/rate-limit";

describe("createInMemoryRateLimiter", () => {
  it("allows requests up to capacity, then denies", async () => {
    let currentMs = 0;
    const limiter = createInMemoryRateLimiter({ capacity: 2, refillPerSecond: 0, now: () => currentMs });

    expect((await limiter.consume("user-1")).allowed).toBe(true);
    expect((await limiter.consume("user-1")).allowed).toBe(true);
    expect((await limiter.consume("user-1")).allowed).toBe(false);
  });

  it("refills tokens over time", async () => {
    let currentMs = 0;
    const limiter = createInMemoryRateLimiter({ capacity: 1, refillPerSecond: 1, now: () => currentMs });

    expect((await limiter.consume("user-1")).allowed).toBe(true);
    expect((await limiter.consume("user-1")).allowed).toBe(false);

    currentMs += 1000;
    expect((await limiter.consume("user-1")).allowed).toBe(true);
  });

  it("reports Retry-After seconds when denied and resets once the window refills", async () => {
    let currentMs = 0;
    const limiter = createInMemoryRateLimiter({ capacity: 1, refillPerSecond: 0.5, now: () => currentMs });

    expect((await limiter.consume("user-1")).allowed).toBe(true);
    const denied = await limiter.consume("user-1");
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSeconds).toBe(2);
    expect(rateLimitResponseHeaders(denied)).toEqual({ "Retry-After": "2" });

    // Still denied until enough time has passed for one token to refill.
    currentMs += 1000;
    expect((await limiter.consume("user-1")).allowed).toBe(false);
    currentMs += 1000;
    const allowed = await limiter.consume("user-1");
    expect(allowed.allowed).toBe(true);
    expect(allowed.retryAfterSeconds).toBe(0);
  });

  it("tracks separate buckets per key", async () => {
    const limiter = createInMemoryRateLimiter({ capacity: 1, refillPerSecond: 0 });
    expect((await limiter.consume("user-a")).allowed).toBe(true);
    expect((await limiter.consume("user-b")).allowed).toBe(true);
    expect((await limiter.consume("user-a")).allowed).toBe(false);
  });

  it("bounds memory by evicting old buckets once maxBuckets is exceeded", async () => {
    const limiter = createInMemoryRateLimiter({ capacity: 5, refillPerSecond: 0, maxBuckets: 3 });
    // A flood of distinct (e.g. attacker-spoofed) keys must not grow the
    // underlying Map without bound.
    for (let i = 0; i < 100; i += 1) {
      await limiter.consume(`flood-key-${i}`);
    }
    // The very first key should have been evicted long ago, so it gets a
    // fresh full bucket again rather than continuing a prior count.
    const result = await limiter.consume("flood-key-0");
    expect(result.remaining).toBe(4);
  });
});

describe("createUpstashRateLimiter", () => {
  it("allows when the incremented count is within the limit", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => [{ result: 3 }, { result: 1 }] });
    const limiter = createUpstashRateLimiter({ url: "https://example.upstash.io", token: "t", limit: 5, windowSeconds: 60, fetchImpl });

    const result = await limiter.consume("user-1");
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(2);
  });

  it("denies once the count exceeds the limit", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => [{ result: 10 }, { result: 1 }] });
    const limiter = createUpstashRateLimiter({ url: "https://example.upstash.io", token: "t", limit: 5, windowSeconds: 60, fetchImpl });

    const result = await limiter.consume("user-1");
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
  });

  it("throws when the Upstash request fails", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 500, text: async () => "boom" });
    const limiter = createUpstashRateLimiter({ url: "https://example.upstash.io", token: "t", limit: 5, windowSeconds: 60, fetchImpl });

    await expect(limiter.consume("user-1")).rejects.toThrow(/500/);
  });
});

describe("consumeRateLimit", () => {
  it("returns the limiter's real result when it does not throw", async () => {
    const limiter = createInMemoryRateLimiter({ capacity: 1, refillPerSecond: 0 });
    const result = await consumeRateLimit(limiter, "user-1");
    expect(result.allowed).toBe(true);
  });

  it("fails open (allows the request) when the limiter throws, e.g. an Upstash outage", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const throwingLimiter: RateLimiter = {
      consume: async () => {
        throw new Error("Upstash unreachable");
      },
    };

    const result = await consumeRateLimit(throwingLimiter, "user-1");
    expect(result.allowed).toBe(true);
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });
});

describe("getRateLimiter", () => {
  const originalUrl = process.env.UPSTASH_REDIS_REST_URL;
  const originalToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  beforeEach(() => {
    resetRateLimiterForTests();
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  afterEach(() => {
    if (originalUrl) process.env.UPSTASH_REDIS_REST_URL = originalUrl;
    if (originalToken) process.env.UPSTASH_REDIS_REST_TOKEN = originalToken;
    resetRateLimiterForTests();
  });

  it("defaults to an in-memory limiter with no Upstash env vars configured", async () => {
    const limiter = getRateLimiter();
    const result = await limiter.consume("user-1");
    expect(result.allowed).toBe(true);
  });

  it("caches the limiter instance across calls", () => {
    expect(getRateLimiter()).toBe(getRateLimiter());
  });

  it("honors RATE_LIMIT_MAX_REQUESTS and RATE_LIMIT_WINDOW_MS", async () => {
    const originalMax = process.env.RATE_LIMIT_MAX_REQUESTS;
    const originalWindow = process.env.RATE_LIMIT_WINDOW_MS;
    try {
      process.env.RATE_LIMIT_MAX_REQUESTS = "2";
      process.env.RATE_LIMIT_WINDOW_MS = "1000";
      resetRateLimiterForTests();
      const limiter = getRateLimiter();
      expect((await limiter.consume("user-2")).allowed).toBe(true);
      expect((await limiter.consume("user-2")).allowed).toBe(true);
      const denied = await limiter.consume("user-2");
      expect(denied.allowed).toBe(false);
      expect(denied.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    } finally {
      if (originalMax !== undefined) process.env.RATE_LIMIT_MAX_REQUESTS = originalMax;
      else delete process.env.RATE_LIMIT_MAX_REQUESTS;
      if (originalWindow !== undefined) process.env.RATE_LIMIT_WINDOW_MS = originalWindow;
      else delete process.env.RATE_LIMIT_WINDOW_MS;
      resetRateLimiterForTests();
    }
  });
});
