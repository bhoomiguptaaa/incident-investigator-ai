import { detectAnomalies, type MetricSeriesAnalysis } from "@/lib/investigation/anomaly-detector";
import type { Incident, LogEvent, MetricEvent } from "@/lib/types";

const MAX_LOG_SIGNALS = 8;
const MAX_METRIC_HIGHLIGHTS = 6;

const LOG_LEVEL_PRIORITY: Record<LogEvent["level"], number> = {
  fatal: 4,
  error: 3,
  warn: 2,
  info: 1,
  debug: 0,
};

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

  const anomalyResult = detectAnomalies(metricEvents);
  const anomalousSeries = anomalyResult.series
    .filter((series) => series.isAnomalous)
    .sort(
      (a, b) =>
        b.maxZScore - a.maxZScore ||
        b.deviationRatio - a.deviationRatio ||
        a.service.localeCompare(b.service) ||
        a.metric.localeCompare(b.metric),
    );
  const normalSeries = anomalyResult.series
    .filter((series) => !series.isAnomalous)
    .sort(
      (a, b) =>
        Math.abs(b.peakValue) - Math.abs(a.peakValue) ||
        a.service.localeCompare(b.service) ||
        a.metric.localeCompare(b.metric),
    );

  const topSeries: MetricSeriesAnalysis[] =
    anomalousSeries.length > 0
      ? anomalousSeries.slice(0, MAX_METRIC_HIGHLIGHTS)
      : normalSeries.slice(0, MAX_METRIC_HIGHLIGHTS);

  if (topSeries.length > 0) {
    if (anomalousSeries.length > 0) {
      lines.push(
        `Metric anomalies (${anomalyResult.filteredNormalPoints} normal points filtered, ${anomalyResult.anomalousPoints} anomalous):`,
      );
    } else {
      lines.push("Metric highlights:");
    }
    for (const metric of topSeries) {
      if (metric.isAnomalous) {
        const strongestInterval = metric.intervals.reduce((best, interval) =>
          interval.maxZScore > best.maxZScore ? interval : best,
        );
        if (strongestInterval.direction === "drop") {
          lines.push(
            `- ${metric.service} ${metric.metric}: dropped from ${Number(metric.baseline.toFixed(2))} to ${strongestInterval.minValue} (peak ${metric.peakValue}, z=${strongestInterval.maxZScore.toFixed(1)}) window ${strongestInterval.startTimestamp}..${strongestInterval.endTimestamp}`,
          );
        } else {
          lines.push(
            `- ${metric.service} ${metric.metric}: peak ${metric.peakValue} (baseline ~${Number(metric.baseline.toFixed(2))}, z=${strongestInterval.maxZScore.toFixed(1)}) at ${strongestInterval.peakTimestamp}`,
          );
        }
      } else {
        lines.push(`- ${metric.service} ${metric.metric}: peak ${metric.peakValue} at ${metric.peakTimestamp}`);
      }
    }
  }

  return lines.join("\n");
}
