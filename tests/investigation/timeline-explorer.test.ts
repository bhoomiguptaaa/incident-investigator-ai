import { describe, it, expect } from "vitest";
import type { TimelineEntry } from "@/lib/investigation/timeline";
import {
  ALL_TIMELINE_LEVEL_BUCKETS,
  buildTimelineChartData,
  entryMatchesEvidence,
  filterTimelineEntries,
  formatRelativeTimestamp,
  groupTimelineEntries,
  selectTimelineMetricSeries,
  timelineMetricUnit,
} from "@/lib/investigation/timeline-explorer";

const base = "2026-01-01T10:00:00.000Z";

function logEntry(
  id: string,
  offsetSeconds: number,
  overrides: Partial<Extract<TimelineEntry, { kind: "log" }>> = {},
): TimelineEntry {
  return {
    id,
    kind: "log",
    timestamp: new Date(new Date(base).getTime() + offsetSeconds * 1000).toISOString(),
    service: "checkout-service",
    level: "info",
    template: "request completed",
    count: 1,
    ...overrides,
  };
}

function metricEntry(
  id: string,
  offsetSeconds: number,
  value: number,
  overrides: Partial<Extract<TimelineEntry, { kind: "metric" }>> = {},
): TimelineEntry {
  return {
    id,
    kind: "metric",
    timestamp: new Date(new Date(base).getTime() + offsetSeconds * 1000).toISOString(),
    service: "postgres",
    metric: "active_connections",
    value,
    ...overrides,
  };
}

describe("groupTimelineEntries", () => {
  it("collapses consecutive identical log rows and keeps the time span", () => {
    const groups = groupTimelineEntries([
      logEntry("L1", 0),
      logEntry("L2", 30),
      logEntry("L3", 60),
      logEntry("L4", 90),
      logEntry("L5", 120, { template: "different message" }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.count).toBe(4);
    expect(groups[0]?.label).toBe("request completed");
    expect(groups[0]?.startTimestamp).toBe("2026-01-01T10:00:00.000Z");
    expect(groups[0]?.endTimestamp).toBe("2026-01-01T10:01:30.000Z");
    expect(groups[1]?.count).toBe(1);
  });

  it("collapses consecutive identical metric rows with min, max, and latest values", () => {
    const groups = groupTimelineEntries([
      metricEntry("M1", 0, 20),
      metricEntry("M2", 30, 95),
      metricEntry("M3", 60, 40),
      metricEntry("M4", 90, 10, { metric: "query_duration_ms" }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.kind).toBe("metric");
    expect(groups[0]?.count).toBe(3);
    expect(groups[0]?.minValue).toBe(20);
    expect(groups[0]?.maxValue).toBe(95);
    expect(groups[0]?.latestValue).toBe(40);
    expect(groups[0]?.startTimestamp).toBe("2026-01-01T10:00:00.000Z");
    expect(groups[0]?.endTimestamp).toBe("2026-01-01T10:01:00.000Z");
    expect(groups[1]?.label).toBe("query_duration_ms");
  });

  it("does not merge non-consecutive identical rows", () => {
    const groups = groupTimelineEntries([
      logEntry("L1", 0, { service: "gateway", template: "ok" }),
      logEntry("L2", 10, { service: "postgres", template: "slow" }),
      logEntry("L3", 20, { service: "gateway", template: "ok" }),
    ]);
    expect(groups).toHaveLength(3);
  });
});

describe("formatRelativeTimestamp", () => {
  it("formats offsets as +M:SS and +H:MM:SS", () => {
    expect(formatRelativeTimestamp("2026-01-01T10:00:00.000Z", base)).toBe("+0:00");
    expect(formatRelativeTimestamp("2026-01-01T10:00:30.000Z", base)).toBe("+0:30");
    expect(formatRelativeTimestamp("2026-01-01T10:04:15.000Z", base)).toBe("+4:15");
    expect(formatRelativeTimestamp("2026-01-01T11:02:03.000Z", base)).toBe("+1:02:03");
  });

  it("clamps timestamps before the base to +0:00", () => {
    expect(formatRelativeTimestamp("2026-01-01T09:59:00.000Z", base)).toBe("+0:00");
  });
});

describe("filterTimelineEntries", () => {
  const entries: TimelineEntry[] = [
    logEntry("L1", 0, { service: "gateway", level: "info" }),
    logEntry("L2", 10, { service: "gateway", level: "warn" }),
    logEntry("L3", 20, { service: "postgres", level: "error" }),
    logEntry("L4", 30, { service: "postgres", level: "fatal" }),
    metricEntry("M1", 40, 12),
  ];

  it("hides INFO rows when anomalies-only default is on", () => {
    const filtered = filterTimelineEntries(entries, {
      service: "all",
      levels: ALL_TIMELINE_LEVEL_BUCKETS,
      anomaliesOnly: true,
    });
    expect(filtered.map((entry) => entry.id)).toEqual(["L2", "L3", "L4", "M1"]);
  });

  it("shows INFO rows when anomalies-only is off", () => {
    const filtered = filterTimelineEntries(entries, {
      service: "all",
      levels: ALL_TIMELINE_LEVEL_BUCKETS,
      anomaliesOnly: false,
    });
    expect(filtered.map((entry) => entry.id)).toEqual(["L1", "L2", "L3", "L4", "M1"]);
  });

  it("filters by service and level bucket", () => {
    const filtered = filterTimelineEntries(entries, {
      service: "postgres",
      levels: ["ERROR"],
      anomaliesOnly: true,
    });
    expect(filtered.map((entry) => entry.id)).toEqual(["L3", "L4"]);
  });

  it("hides routine non-anomalous METRIC samples when anomalies-only is on", () => {
    const entriesWithMetrics: TimelineEntry[] = [
      logEntry("L-warn", 0, { level: "warn" }),
      logEntry("L-error", 5, { level: "error" }),
      ...Array.from({ length: 6 }, (_, index) =>
        metricEntry(`ROUTINE-${index}`, index * 10, 10, { metric: "memory_mb" }),
      ),
      ...Array.from({ length: 6 }, (_, index) =>
        metricEntry(`SPIKE-${index}`, index * 10, index === 4 ? 95 : 20, {
          metric: "active_connections",
        }),
      ),
    ];
    const filtered = filterTimelineEntries(entriesWithMetrics, {
      service: "all",
      levels: ALL_TIMELINE_LEVEL_BUCKETS,
      anomaliesOnly: true,
    });
    expect(filtered.map((entry) => entry.id)).toEqual(["L-warn", "L-error", "SPIKE-4"]);

    const all = filterTimelineEntries(entriesWithMetrics, {
      service: "all",
      levels: ALL_TIMELINE_LEVEL_BUCKETS,
      anomaliesOnly: false,
    });
    expect(all).toHaveLength(entriesWithMetrics.length);
  });
});

describe("entryMatchesEvidence", () => {
  it("matches by event key", () => {
    expect(
      entryMatchesEvidence(logEntry("L1", 0), {
        predictionId: "P1",
        evidenceKeys: ["log_event:L1"],
      }),
    ).toBe(true);
    expect(
      entryMatchesEvidence(metricEntry("M1", 0, 10), {
        predictionId: "P1",
        evidenceKeys: ["metric_event:M1"],
      }),
    ).toBe(true);
  });

  it("matches by timestamp or snippet when no id key is present", () => {
    const entry = logEntry("L9", 30, { template: "connection pool exhausted" });
    expect(
      entryMatchesEvidence(entry, {
        predictionId: "P1",
        evidenceKeys: [],
        items: [
          {
            key: "log_event:OTHER",
            sourceType: "log_event",
            sourceId: "OTHER",
            summary: `checkout-service [error] connection pool exhausted at ${entry.timestamp}`,
          },
        ],
      }),
    ).toBe(true);
  });

  it("does not match unrelated evidence", () => {
    expect(
      entryMatchesEvidence(logEntry("L1", 0), {
        predictionId: "P1",
        evidenceKeys: ["metric_event:M1"],
        items: [
          {
            key: "log_event:L2",
            sourceType: "log_event",
            sourceId: "L2",
            summary: "something else at 2026-01-01T10:09:00.000Z",
          },
        ],
      }),
    ).toBe(false);
    expect(entryMatchesEvidence(logEntry("L1", 0), null)).toBe(false);
  });
});

describe("metric overlay helpers", () => {
  it("prefers active_connections and query_duration_ms when present", () => {
    const entries: TimelineEntry[] = [
      metricEntry("M1", 0, 20, { metric: "cpu_usage" }),
      metricEntry("M2", 30, 25, { metric: "active_connections" }),
      metricEntry("M3", 60, 120, { metric: "query_duration_ms" }),
    ];
    const series = selectTimelineMetricSeries(entries);
    expect(series.map((item) => item.metric)).toEqual([
      "active_connections",
      "query_duration_ms",
    ]);
  });

  it("prefers incident faulting/affected services over postgres defaults", () => {
    const entries: TimelineEntry[] = [
      ...Array.from({ length: 6 }, (_, index) =>
        metricEntry(`PG-CONN-${index}`, index * 10, 20, { metric: "active_connections" }),
      ),
      ...Array.from({ length: 6 }, (_, index) =>
        metricEntry(`PG-DUR-${index}`, index * 10, 12, { metric: "query_duration_ms" }),
      ),
      ...Array.from({ length: 6 }, (_, index) =>
        metricEntry(`REDIS-${index}`, index * 10, 2, {
          service: "redis",
          metric: "latency_ms",
        }),
      ),
      ...Array.from({ length: 6 }, (_, index) =>
        metricEntry(`INV-${index}`, index * 10, index >= 4 ? 20 : 86, {
          service: "inventory-service",
          metric: "cache_hit_rate",
        }),
      ),
    ];
    const series = selectTimelineMetricSeries(entries, 2, ["redis", "inventory-service"]);
    expect(series.map((item) => `${item.service}::${item.metric}`)).toEqual([
      "redis::latency_ms",
      "inventory-service::cache_hit_rate",
    ]);
  });

  it("maps metric names to concise axis units", () => {
    expect(timelineMetricUnit("latency_ms")).toBe("ms");
    expect(timelineMetricUnit("active_connections")).toBe("conns");
    expect(timelineMetricUnit("cache_hit_rate")).toBe("%");
    expect(timelineMetricUnit("cpu_percent")).toBe("%");
  });

  it("collects WARN and ERROR timestamps for reference markers", () => {
    const entries: TimelineEntry[] = [
      logEntry("L1", 10, { level: "warn" }),
      logEntry("L2", 20, { level: "error" }),
      metricEntry("M1", 0, 20),
      metricEntry("M2", 30, 25),
    ];
    const series = selectTimelineMetricSeries(entries);
    const chart = buildTimelineChartData(entries, series);
    expect(chart.points).toHaveLength(4);
    expect(chart.warnTimestamps).toEqual(["2026-01-01T10:00:10.000Z"]);
    expect(chart.errorTimestamps).toEqual(["2026-01-01T10:00:20.000Z"]);
  });
});
