import { describe, it, expect } from "vitest";
import { detectAnomalies } from "@/lib/investigation/anomaly-detector";
import type { MetricEvent } from "@/lib/types";

function series(
  service: string,
  metric: string,
  values: number[],
): MetricEvent[] {
  return values.map((value, index) => ({
    id: `${service}-${metric}-${index}`,
    incidentId: "INC-TEST",
    timestamp: `2026-01-01T10:${String(index).padStart(2, "0")}:00.000Z`,
    service,
    metric,
    value,
  }));
}

describe("detectAnomalies", () => {
  it("returns no anomalies and no NaN for a zero-variance series", () => {
    const result = detectAnomalies(series("payment-service", "memory_mb", [300, 300, 300, 300, 300, 300]));

    expect(result.intervals).toEqual([]);
    expect(result.anomalousPoints).toBe(0);
    expect(result.filteredNormalPoints).toBe(6);
    expect(result.series[0]?.isAnomalous).toBe(false);
    expect(Number.isNaN(result.series[0]?.maxZScore)).toBe(false);
    expect(result.series[0]?.pointAnalyses.every((point) => point.zScore === 0)).toBe(true);
  });

  it("falls back gracefully when a series has fewer than 4 points", () => {
    const result = detectAnomalies(series("postgres", "active_connections", [18, 20, 200]));

    expect(result.intervals).toEqual([]);
    expect(result.anomalousPoints).toBe(0);
    expect(result.filteredNormalPoints).toBe(3);
    expect(result.series[0]?.isAnomalous).toBe(false);
  });

  it("detects a spike interval against a flat baseline", () => {
    const result = detectAnomalies(
      series("checkout-service", "error_rate", [0.4, 0.3, 0.5, 38, 41, 42]),
    );

    expect(result.intervals).toHaveLength(1);
    const interval = result.intervals[0]!;
    expect(interval.service).toBe("checkout-service");
    expect(interval.metric).toBe("error_rate");
    expect(interval.direction).toBe("spike");
    expect(interval.peakValue).toBe(42);
    expect(interval.startTimestamp).toBe("2026-01-01T10:03:00.000Z");
    expect(interval.endTimestamp).toBe("2026-01-01T10:05:00.000Z");
    expect(interval.anomalousPoints).toBe(3);
    expect(interval.maxZScore).toBeGreaterThan(3);
    expect(result.anomalousPoints).toBe(3);
    expect(result.filteredNormalPoints).toBe(3);
  });

  it("detects a drop interval and ranks stronger anomalies first", () => {
    const result = detectAnomalies([
      ...series("inventory-service", "cache_hit_rate", [86, 85, 87, 0, 0, 0]),
      ...series("postgres", "db_load", [28, 29, 27, 89, 91, 90]),
    ]);

    const services = result.intervals.map((interval) => interval.service);
    expect(services).toContain("inventory-service");
    expect(services).toContain("postgres");
    const drop = result.intervals.find((interval) => interval.service === "inventory-service")!;
    expect(drop.direction).toBe("drop");
    expect(drop.minValue).toBe(0);
    expect(drop.deviationRatio).toBeCloseTo(1, 5);
  });

  it("treats a step change from a zero-variance early baseline as anomalous", () => {
    const result = detectAnomalies(series("gateway", "http_5xx", [0, 0, 0, 12, 15, 18]));

    expect(result.intervals).toHaveLength(1);
    expect(result.intervals[0]?.direction).toBe("spike");
    expect(result.intervals[0]?.peakValue).toBe(18);
  });
});
