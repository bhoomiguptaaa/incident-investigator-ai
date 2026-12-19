import type { TimelineEntry } from "@/lib/investigation/timeline";
import { detectAnomalies } from "@/lib/investigation/anomaly-detector";
import type { EvidenceSourceType, LogLevel, MetricEvent } from "@/lib/types";

export type TimelineLevelBucket = "INFO" | "WARN" | "ERROR" | "METRIC";

export const ALL_TIMELINE_LEVEL_BUCKETS: TimelineLevelBucket[] = [
  "INFO",
  "WARN",
  "ERROR",
  "METRIC",
];

export interface TimelineEvidenceItem {
  key: string;
  sourceType: EvidenceSourceType;
  sourceId: string;
  summary?: string;
  similarity?: number;
}

export interface TimelineEvidenceHighlight {
  predictionId: string | null;
  evidenceKeys: string[];
  items?: TimelineEvidenceItem[];
}

export interface TimelineFilters {
  service: string | "all";
  levels: readonly TimelineLevelBucket[];
  anomaliesOnly: boolean;
}

export interface TimelineGroup {
  id: string;
  kind: TimelineEntry["kind"];
  entries: TimelineEntry[];
  count: number;
  service: string;
  bucket: TimelineLevelBucket;
  /** Raw log level for log entries, undefined for metrics. */
  level?: LogLevel;
  label: string;
  startTimestamp: string;
  endTimestamp: string;
  minValue?: number;
  maxValue?: number;
  latestValue?: number;
}

export function timelineLevelBucket(entry: TimelineEntry): TimelineLevelBucket {
  if (entry.kind === "metric") return "METRIC";
  if (entry.level === "warn") return "WARN";
  if (entry.level === "error" || entry.level === "fatal") return "ERROR";
  return "INFO";
}

/**
 * Filters timeline entries by service, level bucket, and the default-on
 * anomalies-only switch (which hides INFO rows so warnings, errors, and
 * metrics appear first).
 */
export function filterTimelineEntries(
  entries: TimelineEntry[],
  filters: TimelineFilters,
): TimelineEntry[] {
  const allowedLevels = new Set(filters.levels);
  return entries.filter((entry) => {
    if (filters.service !== "all" && entry.service !== filters.service) return false;
    const bucket = timelineLevelBucket(entry);
    if (!allowedLevels.has(bucket)) return false;
    if (filters.anomaliesOnly && bucket === "INFO") return false;
    return true;
  });
}

function groupKey(entry: TimelineEntry): string {
  if (entry.kind === "metric") {
    return `metric\u0000${entry.service}\u0000${entry.metric}`;
  }
  return `log\u0000${entry.service}\u0000${entry.level}\u0000${entry.template}`;
}

/**
 * Collapses consecutive entries with the same service, level bucket, and
 * message/metric key into groups. Metrics carry min/max/latest values.
 */
export function groupTimelineEntries(entries: TimelineEntry[]): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  let currentKey: string | null = null;
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    const key = groupKey(entry);
    if (last && currentKey === key) {
      last.entries.push(entry);
      last.count = last.entries.length;
      last.endTimestamp = entry.timestamp;
      if (entry.kind === "metric") {
        last.minValue = Math.min(last.minValue ?? entry.value, entry.value);
        last.maxValue = Math.max(last.maxValue ?? entry.value, entry.value);
        last.latestValue = entry.value;
      }
      continue;
    }
    currentKey = key;
    const bucket = timelineLevelBucket(entry);
    const group: TimelineGroup = {
      id: `${groups.length}-${key}`,
      kind: entry.kind,
      entries: [entry],
      count: 1,
      service: entry.service,
      bucket,
      label: entry.kind === "metric" ? entry.metric : entry.template,
      startTimestamp: entry.timestamp,
      endTimestamp: entry.timestamp,
    };
    if (entry.kind === "log") {
      group.level = entry.level;
    } else {
      group.minValue = entry.value;
      group.maxValue = entry.value;
      group.latestValue = entry.value;
    }
    groups.push(group);
  }
  return groups;
}

const pad2 = (value: number): string => String(value).padStart(2, "0");

/** Formats a timestamp as a relative offset like `+0:00`, `+0:30`, `+4:15`. */
export function formatRelativeTimestamp(
  isoTimestamp: string,
  baseIsoTimestamp: string,
): string {
  const time = new Date(isoTimestamp).getTime();
  const base = new Date(baseIsoTimestamp).getTime();
  if (!Number.isFinite(time) || !Number.isFinite(base)) return "—";
  const totalSeconds = Math.max(0, Math.floor((time - base) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `+${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  return `+${minutes}:${pad2(seconds)}`;
}

/** Earliest timestamp in the timeline, used as the relative-time origin. */
export function timelineBaseTimestamp(entries: TimelineEntry[]): string | null {
  let earliest: string | null = null;
  for (const entry of entries) {
    if (!earliest || entry.timestamp.localeCompare(earliest) < 0) earliest = entry.timestamp;
  }
  return earliest;
}

/**
 * True when a timeline row is cited by the expanded candidate: by event ID
 * (`log_event:<id>` / `metric_event:<id>`), by timestamp, or by snippet match.
 */
export function entryMatchesEvidence(
  entry: TimelineEntry,
  highlight: TimelineEvidenceHighlight | null | undefined,
): boolean {
  if (!highlight) return false;
  const keyPrefix = entry.kind === "log" ? "log_event" : "metric_event";
  const key = `${keyPrefix}:${entry.id}`;
  if (highlight.evidenceKeys.includes(key)) return true;

  for (const item of highlight.items ?? []) {
    if (item.sourceType !== keyPrefix) continue;
    if (item.sourceId === entry.id) return true;
    const summary = item.summary;
    if (!summary) continue;
    if (summary.includes(entry.timestamp)) return true;
    if (entry.kind === "log" && entry.template && summary.includes(entry.template)) return true;
    if (
      entry.kind === "metric" &&
      entry.metric &&
      summary.includes(entry.metric) &&
      summary.includes(String(entry.value))
    ) {
      return true;
    }
  }
  return false;
}

export interface TimelineMetricSeries {
  key: string;
  service: string;
  metric: string;
  color: string;
}

const SERIES_COLORS = ["#38bdf8", "#a78bfa", "#34d399", "#f59e0b"];

/**
 * Picks the metric series to plot: prefers active_connections and
 * query_duration_ms when present, otherwise the strongest anomalous series.
 */
export function selectTimelineMetricSeries(
  entries: TimelineEntry[],
  limit = 2,
): TimelineMetricSeries[] {
  const metricEntries = entries.filter(
    (entry): entry is Extract<TimelineEntry, { kind: "metric" }> => entry.kind === "metric",
  );
  if (metricEntries.length === 0) return [];

  const bySeries = new Map<
    string,
    { service: string; metric: string; events: MetricEvent[] }
  >();
  for (const entry of metricEntries) {
    const key = `${entry.service}\u0000${entry.metric}`;
    const existing = bySeries.get(key);
    const event: MetricEvent = {
      id: entry.id,
      incidentId: "",
      timestamp: entry.timestamp,
      service: entry.service,
      metric: entry.metric,
      value: entry.value,
    };
    if (existing) existing.events.push(event);
    else bySeries.set(key, { service: entry.service, metric: entry.metric, events: [event] });
  }

  const chosen: Array<{ service: string; metric: string }> = [];
  const allSeries = [...bySeries.values()].sort(
    (a, b) => a.metric.localeCompare(b.metric) || a.service.localeCompare(b.service),
  );

  for (const preferred of ["active_connections", "query_duration_ms"]) {
    if (chosen.length >= limit) break;
    const match = allSeries.find(
      (series) =>
        series.metric === preferred &&
        !chosen.some((item) => item.service === series.service && item.metric === series.metric),
    );
    if (match) chosen.push({ service: match.service, metric: match.metric });
  }

  if (chosen.length < limit) {
    const detection = detectAnomalies(metricEntries.map((entry) => ({
      id: entry.id,
      incidentId: "",
      timestamp: entry.timestamp,
      service: entry.service,
      metric: entry.metric,
      value: entry.value,
    })));
    const anomalous = detection.series
      .filter((series) => series.isAnomalous)
      .sort(
        (a, b) =>
          b.maxZScore - a.maxZScore ||
          a.service.localeCompare(b.service) ||
          a.metric.localeCompare(b.metric),
      );
    for (const series of anomalous) {
      if (chosen.length >= limit) break;
      if (chosen.some((item) => item.service === series.service && item.metric === series.metric)) {
        continue;
      }
      chosen.push({ service: series.service, metric: series.metric });
    }
  }

  for (const series of allSeries) {
    if (chosen.length >= limit) break;
    if (chosen.some((item) => item.service === series.service && item.metric === series.metric)) {
      continue;
    }
    chosen.push({ service: series.service, metric: series.metric });
  }

  return chosen.map((series, index) => ({
    key: `${series.service}::${series.metric}`,
    service: series.service,
    metric: series.metric,
    color: SERIES_COLORS[index % SERIES_COLORS.length] ?? "#38bdf8",
  }));
}

export interface TimelineChartPoint {
  timestamp: string;
  [seriesKey: string]: string | number | null;
}

export interface TimelineChartData {
  points: TimelineChartPoint[];
  warnTimestamps: string[];
  errorTimestamps: string[];
}

export function buildTimelineChartData(
  entries: TimelineEntry[],
  series: readonly TimelineMetricSeries[],
): TimelineChartData {
  const seriesKeys = new Set(series.map((item) => item.key));
  const valuesByTimestamp = new Map<string, Map<string, number>>();
  const timestamps = new Set<string>();
  const warnTimestamps = new Set<string>();
  const errorTimestamps = new Set<string>();

  for (const entry of entries) {
    if (entry.kind === "metric") {
      const key = `${entry.service}::${entry.metric}`;
      if (!seriesKeys.has(key)) continue;
      timestamps.add(entry.timestamp);
      const bySeries = valuesByTimestamp.get(entry.timestamp) ?? new Map<string, number>();
      bySeries.set(key, entry.value);
      valuesByTimestamp.set(entry.timestamp, bySeries);
    } else {
      const bucket = timelineLevelBucket(entry);
      if (bucket === "WARN") {
        warnTimestamps.add(entry.timestamp);
        timestamps.add(entry.timestamp);
      } else if (bucket === "ERROR") {
        errorTimestamps.add(entry.timestamp);
        timestamps.add(entry.timestamp);
      }
    }
  }

  const points = [...timestamps].sort().map((timestamp) => {
    const point: TimelineChartPoint = { timestamp };
    for (const item of series) {
      point[item.key] = valuesByTimestamp.get(timestamp)?.get(item.key) ?? null;
    }
    return point;
  });

  return {
    points,
    warnTimestamps: [...warnTimestamps].sort(),
    errorTimestamps: [...errorTimestamps].sort(),
  };
}
