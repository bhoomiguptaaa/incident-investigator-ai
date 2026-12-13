import type { Incident, LogEvent, MetricEvent } from "@/lib/types";

const MAX_LOG_SIGNALS = 8;
const MAX_METRIC_HIGHLIGHTS = 6;
const MIN_ANOMALY_SERIES_POINTS = 4;
const METRIC_ANOMALY_RATIO_THRESHOLD = 0.6;

const LOG_LEVEL_PRIORITY: Record<LogEvent["level"], number> = {
  fatal: 4,
  error: 3,
  warn: 2,
  info: 1,
  debug: 0,
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

export function buildIncidentSummary(incident: Incident, logEvents: LogEvent[], metricEvents: MetricEvent[]): string {
  const lines: string[] = [
    `Incident ${incident.id}: ${incident.title}`,
    `Severity: ${incident.severity}, Status: ${incident.status}`,
    `Started: ${incident.startedAt}${incident.resolvedAt ? `, Resolved: ${incident.resolvedAt}` : ""}`,
    `Affected services: ${incident.affectedServices.join(", ") || "unknown"}`,
  ];

  const logGroups = new Map<
    string,
    { service: string; level: LogEvent["level"]; template: string; count: number; occurrences: number }
  >();
  for (const event of logEvents) {
    const key = `${event.service}|${event.level}|${event.template}`;
    const existing = logGroups.get(key);
    if (existing) {
      existing.count += event.count;
      existing.occurrences += 1;
    } else {
      logGroups.set(key, {
        service: event.service,
        level: event.level,
        template: event.template,
        count: event.count,
        occurrences: 1,
      });
    }
  }
  const topLogSignals = [...logGroups.values()]
    .sort((a, b) => {
      const levelDiff = LOG_LEVEL_PRIORITY[b.level] - LOG_LEVEL_PRIORITY[a.level];
      if (levelDiff !== 0) return levelDiff;
      // Within info/debug logs, prioritize rare single-occurrence state-change
      // events (e.g. deploy markers) ahead of repeated baseline traffic chatter.
      if (a.level === "info" && (a.occurrences === 1) !== (b.occurrences === 1)) {
        return a.occurrences === 1 ? -1 : 1;
      }
      return b.count - a.count;
    })
    .slice(0, MAX_LOG_SIGNALS);

  if (topLogSignals.length > 0) {
    lines.push("Top log signals:");
    for (const signal of topLogSignals) {
      lines.push(`- [${signal.level}] ${signal.service}: ${signal.template} (x${signal.count})`);
    }
  }

  const metricSeries = new Map<string, MetricEvent[]>();
  for (const event of metricEvents) {
    const key = `${event.service}|${event.metric}`;
    const series = metricSeries.get(key) ?? [];
    series.push(event);
    metricSeries.set(key, series);
  }

  const highlights = [...metricSeries.values()].map((series) => {
    series.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    let peak = series[0]!;
    let minPoint = series[0]!;
    for (const point of series) {
      if (Math.abs(point.value) > Math.abs(peak.value)) peak = point;
      if (point.value < minPoint.value) minPoint = point;
    }

    let isAnomalous = false;
    let deviationRatio = 0;
    let earliestBaseline = peak.value;
    let maxDeviationPoint = peak;

    if (series.length >= MIN_ANOMALY_SERIES_POINTS) {
      const baseWindow = Math.min(3, Math.max(1, Math.floor(series.length / 4)));
      earliestBaseline = median(series.slice(0, baseWindow).map((p) => p.value));
      const scale = Math.max(Math.abs(earliestBaseline), 1.0);
      for (const point of series) {
        const ratio = Math.abs(point.value - earliestBaseline) / scale;
        if (ratio > deviationRatio) {
          deviationRatio = ratio;
          maxDeviationPoint = point;
        }
      }
      isAnomalous = deviationRatio > METRIC_ANOMALY_RATIO_THRESHOLD;
    }

    return {
      service: peak.service,
      metric: peak.metric,
      peakValue: peak.value,
      peakTimestamp: peak.timestamp,
      minValue: minPoint.value,
      earliestBaseline: Number(earliestBaseline.toFixed(2)),
      maxDeviationValue: maxDeviationPoint.value,
      maxDeviationTimestamp: maxDeviationPoint.timestamp,
      isAnomalous,
      deviationRatio,
    };
  });

  const anomalousHighlights = highlights.filter((h) => h.isAnomalous);
  const candidateHighlights = anomalousHighlights.length > 0 ? anomalousHighlights : highlights;

  const topMetrics = candidateHighlights
    .sort((a, b) => {
      if (a.isAnomalous !== b.isAnomalous) return a.isAnomalous ? -1 : 1;
      if (a.isAnomalous && b.isAnomalous && b.deviationRatio !== a.deviationRatio) {
        return b.deviationRatio - a.deviationRatio;
      }
      return Math.abs(b.peakValue) - Math.abs(a.peakValue);
    })
    .slice(0, MAX_METRIC_HIGHLIGHTS);

  if (topMetrics.length > 0) {
    lines.push("Metric highlights:");
    for (const metric of topMetrics) {
      if (metric.isAnomalous && metric.maxDeviationValue < metric.earliestBaseline * 0.5) {
        lines.push(
          `- ${metric.service} ${metric.metric}: dropped from ${metric.earliestBaseline} to ${metric.maxDeviationValue} (peak ${metric.peakValue}) at ${metric.maxDeviationTimestamp}`,
        );
      } else if (metric.isAnomalous) {
        lines.push(
          `- ${metric.service} ${metric.metric}: peak ${metric.peakValue} (baseline ~${metric.earliestBaseline}) at ${metric.peakTimestamp}`,
        );
      } else {
        lines.push(`- ${metric.service} ${metric.metric}: peak ${metric.peakValue} at ${metric.peakTimestamp}`);
      }
    }
  }

  return lines.join("\n");
}
