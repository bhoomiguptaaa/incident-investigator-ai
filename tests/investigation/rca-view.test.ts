import { describe, it, expect } from "vitest";
import {
  buildDependencyChains,
  evaluateVerdict,
  formatResolutionDuration,
  isNearTie,
} from "@/lib/investigation/rca-view";

type Ranked = { rootCause: string; rank: number; confidence: number };

function candidate(rootCause: string, rank: number, confidence: number): Ranked {
  return { rootCause, rank, confidence };
}

describe("evaluateVerdict", () => {
  const candidates: Ranked[] = [
    candidate("db_connection_pool_exhaustion", 1, 0.8),
    candidate("cpu_spike", 2, 0.5),
    candidate("memory_leak", 3, 0.3),
    candidate("redis_unavailable", 4, 0.1),
  ];

  it("labels a top-1 ground truth match", () => {
    const verdict = evaluateVerdict(candidates, "db_connection_pool_exhaustion");
    expect(verdict.kind).toBe("top1");
    expect(verdict.label).toBe("Ground truth #1");
    expect(verdict.matchedRank).toBe(1);
  });

  it("labels a ground truth match within top-3 but not top-1", () => {
    const verdict = evaluateVerdict(candidates, "cpu_spike");
    expect(verdict.kind).toBe("top3");
    expect(verdict.label).toBe("Ground truth in top-3, not top-1");
    expect(verdict.matchedRank).toBe(2);
  });

  it("labels a ground truth match outside top-3 or missing as a miss", () => {
    expect(evaluateVerdict(candidates, "redis_unavailable").kind).toBe("miss");
    expect(evaluateVerdict(candidates, "redis_unavailable").label).toBe("Missed in top-3");
    expect(evaluateVerdict(candidates, "network_partition").kind).toBe("miss");
    expect(evaluateVerdict(candidates, "network_partition").matchedRank).toBeNull();
  });

  it("returns no badge when there is no ground truth", () => {
    const verdict = evaluateVerdict(candidates, null);
    expect(verdict.kind).toBe("unknown");
    expect(verdict.label).toBeNull();
  });

  it("normalizes slug separators when matching", () => {
    expect(evaluateVerdict(candidates, "DB Connection Pool Exhaustion").kind).toBe("top1");
  });
});

describe("isNearTie", () => {
  it("flags top-two scores inside the 0.05 threshold", () => {
    expect(
      isNearTie([candidate("a", 1, 0.62), candidate("b", 2, 0.61)]),
    ).toBe(true);
    expect(
      isNearTie([candidate("a", 1, 0.62), candidate("b", 2, 0.57)]),
    ).toBe(true);
  });

  it("does not flag scores farther apart than 0.05", () => {
    expect(
      isNearTie([candidate("a", 1, 0.62), candidate("b", 2, 0.56)]),
    ).toBe(false);
  });

  it("does not flag fewer than two candidates", () => {
    expect(isNearTie([candidate("a", 1, 0.62)])).toBe(false);
  });
});

describe("formatResolutionDuration", () => {
  it("formats a resolved incident duration", () => {
    const startedAt = "2026-01-01T10:00:00.000Z";
    const resolvedAt = "2026-01-01T10:35:00.000Z";
    expect(formatResolutionDuration(startedAt, resolvedAt)).toBe("35 min");
  });

  it("formats hours and days when longer", () => {
    expect(
      formatResolutionDuration("2026-01-01T10:00:00.000Z", "2026-01-01T12:05:00.000Z"),
    ).toBe("2 h 5 min");
    expect(
      formatResolutionDuration("2026-01-01T10:00:00.000Z", "2026-01-03T12:00:00.000Z"),
    ).toBe("2 d 2 h");
  });

  it("shows Ongoing when the incident is unresolved", () => {
    expect(formatResolutionDuration("2026-01-01T10:00:00.000Z", null)).toBe("Ongoing");
  });
});

describe("buildDependencyChains", () => {
  it("builds horizontal chains from directed edges", () => {
    const chains = buildDependencyChains([
      { sourceService: "gateway", targetService: "checkout-service" },
      { sourceService: "checkout-service", targetService: "payment-service" },
      { sourceService: "payment-service", targetService: "postgres" },
      { sourceService: "gateway", targetService: "inventory-service" },
      { sourceService: "inventory-service", targetService: "redis" },
    ]);
    expect(chains).toContainEqual([
      "gateway",
      "checkout-service",
      "payment-service",
      "postgres",
    ]);
    expect(chains).toContainEqual(["gateway", "inventory-service", "redis"]);
  });

  it("is cycle-safe and returns no chains with no edges", () => {
    const chains = buildDependencyChains([
      { sourceService: "a", targetService: "b" },
      { sourceService: "b", targetService: "a" },
    ]);
    expect(chains.length).toBeGreaterThan(0);
    expect(buildDependencyChains([])).toEqual([]);
  });
});
