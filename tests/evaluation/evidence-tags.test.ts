import { describe, it, expect } from "vitest";
import { evidenceTagMatches } from "@/lib/evaluation/evidence-tags";

describe("evidenceTagMatches", () => {
  it("matches a tag against a summary containing most of its significant keywords", () => {
    expect(evidenceTagMatches("db_pool_at_limit", "postgres: active connections at pool limit")).toBe(true);
    expect(evidenceTagMatches("connection_timeout", "payment-service: connection timeout waiting for pool")).toBe(true);
    expect(evidenceTagMatches("worker_retry", "payment-service: worker retrying after connection timeout")).toBe(true);
  });

  it("does not match an unrelated summary", () => {
    expect(evidenceTagMatches("db_pool_at_limit", "inventory-service: cpu saturation detected")).toBe(false);
  });

  it("ignores short/insignificant words like 'at'", () => {
    expect(evidenceTagMatches("db_pool_at_limit", "the pool limit was reached")).toBe(true);
  });

  it("returns false for a tag with no significant keywords", () => {
    expect(evidenceTagMatches("at_in_on", "any text here")).toBe(false);
  });

  it("requires every significant keyword, not just a majority -- a single generic word must not carry the match alone", () => {
    // "db_pool_at_limit" has two significant keywords: "pool" and "limit".
    // A summary that mentions an unrelated pool (e.g. a thread pool on a
    // different service) but never "limit" must not count as a match.
    expect(evidenceTagMatches("db_pool_at_limit", "worker-service: thread pool resized")).toBe(false);
  });

  it("matches morphological and domain equivalents while still requiring all concepts in the tag", () => {
    expect(evidenceTagMatches("db_load_increase", "inventory-service [warn] database load increasing due to cache fallback")).toBe(true);
    expect(evidenceTagMatches("queue_depth_growth", "payment-service [warn] queue depth growing beyond normal range")).toBe(true);
    expect(evidenceTagMatches("oom_restart", "payment-service [fatal] payment-service out of memory, process restarting")).toBe(true);
    expect(evidenceTagMatches("cache_connection_error", "inventory-service [error] redis connection refused")).toBe(true);
    expect(evidenceTagMatches("cache_connection_error", "inventory-service [error] cache unavailable")).toBe(false);
  });
});
