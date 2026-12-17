import type { MetricEvent } from "@/lib/types";

/**
 * Statistical pre-filtering for metric time series.
 *
 * Each `(service, metric)` series is compared against an early baseline
 * window. Points are scored by a robust z-score (`|value - baseline| / scale`)
 * where the scale is the larger of the baseline standard deviation, 10% of
 * the baseline magnitude, and an absolute floor of 1.0. This keeps zero-
 * variance baselines (e.g. error_rate sitting at 0.4 before a step change)
 * usable without dividing by zero.
 *
 * Series with fewer than 4 points, or with zero variance across the whole
 * series, produce no anomalies and fall back to plain peak summaries.
 */
export const MIN_ANOMALY_SERIES_POINTS = 4;
export const ANOMALY_Z_SCORE_THRESHOLD = 3;
const BASELINE_WINDOW_MAX = 3;
const RELATIVE_SCALE_FLOOR = 0.1;
const ABSOLUTE_SCALE_FLOOR = 1.0;

export type AnomalyDirection = "spike" | "drop";

export interface AnomalousInterval {
  service: string;
  metric: string;
  startTimestamp: string;
  endTimestamp: string;
  peakTimestamp: string;
  baseline: number;
  peakValue: number;
  minValue: number;
  maxZScore: number;
  deviationRatio: number;
  direction: AnomalyDirection;
  anomalousPoints: number;
  totalPoints: number;
}

export interface MetricPointAnalysis {
  event: MetricEvent;
  zScore: number;
  isAnomalous: boolean;
}

export interface MetricSeriesAnalysis {
  service: string;
  metric: string;
  baseline: number;
  scale: number;
  peakValue: number;
  peakTimestamp: string;
  minValue: number;
  minTimestamp: string;
  maxZScore: number;
  deviationRatio: number;
  isAnomalous: boolean;
  pointAnalyses: MetricPointAnalysis[];
  intervals: AnomalousInterval[];
  filteredNormalPoints: number;
}

export interface AnomalyDetectionResult {
  series: MetricSeriesAnalysis[];
  intervals: AnomalousInterval[];
  totalPoints: number;
  anomalousPoints: number;
  filteredNormalPoints: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function standardDeviation(values: number[], mean: number): number {
  if (values.length === 0) return 0;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function analyzeSeries(service: string, metric: string, events: MetricEvent[]): MetricSeriesAnalysis {
  const ordered = [...events].sort(
    (a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id),
  );

  let peak = ordered[0]!;
  let minPoint = ordered[0]!;
  for (const point of ordered) {
    if (Math.abs(point.value) > Math.abs(peak.value)) peak = point;
    if (point.value < minPoint.value) minPoint = point;
  }

  const hasEnoughPoints = ordered.length >= MIN_ANOMALY_SERIES_POINTS;
  const firstValue = ordered[0]!.value;
  const hasZeroVariance = ordered.every((point) => point.value === firstValue);

  if (!hasEnoughPoints || hasZeroVariance) {
    const baseline = hasZeroVariance ? firstValue : median(ordered.map((point) => point.value));
    const pointAnalyses: MetricPointAnalysis[] = ordered.map((event) => ({
      event,
      zScore: 0,
      isAnomalous: false,
    }));
    return {
      service,
      metric,
      baseline,
      scale: 0,
      peakValue: peak.value,
      peakTimestamp: peak.timestamp,
      minValue: minPoint.value,
      minTimestamp: minPoint.timestamp,
      maxZScore: 0,
      deviationRatio: 0,
      isAnomalous: false,
      pointAnalyses,
      intervals: [],
      filteredNormalPoints: ordered.length,
    };
  }

  const baselineWindow = Math.min(
    BASELINE_WINDOW_MAX,
    Math.max(1, Math.floor(ordered.length / 4)),
  );
  const baselineValues = ordered.slice(0, baselineWindow).map((point) => point.value);
  const baseline = median(baselineValues);
  const baselineStdDev = standardDeviation(baselineValues, baseline);
  const scale = Math.max(
    baselineStdDev,
    Math.abs(baseline) * RELATIVE_SCALE_FLOOR,
    ABSOLUTE_SCALE_FLOOR,
  );

  const pointAnalyses: MetricPointAnalysis[] = ordered.map((event) => {
    const zScore = Math.abs(event.value - baseline) / scale;
    return { event, zScore, isAnomalous: zScore >= ANOMALY_Z_SCORE_THRESHOLD };
  });

  const intervals: AnomalousInterval[] = [];
  let run: MetricPointAnalysis[] = [];
  const flushRun = () => {
    if (run.length === 0) return;
    let runPeak = run[0]!;
    let runMin = run[0]!.event.value;
    for (const point of run) {
      if (point.zScore > runPeak.zScore) runPeak = point;
      if (point.event.value < runMin) runMin = point.event.value;
    }
    const peakValue = runPeak.event.value;
    intervals.push({
      service,
      metric,
      startTimestamp: run[0]!.event.timestamp,
      endTimestamp: run[run.length - 1]!.event.timestamp,
      peakTimestamp: runPeak.event.timestamp,
      baseline,
      peakValue,
      minValue: runMin,
      maxZScore: runPeak.zScore,
      deviationRatio: Math.abs(peakValue - baseline) / Math.max(Math.abs(baseline), 1.0),
      direction: peakValue >= baseline ? "spike" : "drop",
      anomalousPoints: run.length,
      totalPoints: ordered.length,
    });
    run = [];
  };
  for (const point of pointAnalyses) {
    if (point.isAnomalous) {
      run.push(point);
    } else {
      flushRun();
    }
  }
  flushRun();

  const anomalousPoints = pointAnalyses.filter((point) => point.isAnomalous).length;
  const maxZScore = intervals.reduce((max, interval) => Math.max(max, interval.maxZScore), 0);
  const strongest = intervals.reduce<AnomalousInterval | null>(
    (best, interval) => (!best || interval.maxZScore > best.maxZScore ? interval : best),
    null,
  );

  return {
    service,
    metric,
    baseline,
    scale,
    peakValue: peak.value,
    peakTimestamp: peak.timestamp,
    minValue: minPoint.value,
    minTimestamp: minPoint.timestamp,
    maxZScore,
    deviationRatio: strongest?.deviationRatio ?? 0,
    isAnomalous: intervals.length > 0,
    pointAnalyses,
    intervals,
    filteredNormalPoints: ordered.length - anomalousPoints,
  };
}

/**
 * Scores every metric series and returns anomalous intervals ranked by
 * severity (max z-score, then relative deviation, then service/metric).
 */
export function detectAnomalies(metricEvents: MetricEvent[]): AnomalyDetectionResult {
  const grouped = new Map<string, { service: string; metric: string; events: MetricEvent[] }>();
  for (const event of metricEvents) {
    const key = `${event.service}\u0000${event.metric}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.events.push(event);
    } else {
      grouped.set(key, { service: event.service, metric: event.metric, events: [event] });
    }
  }

  const series = [...grouped.values()].map((entry) => analyzeSeries(entry.service, entry.metric, entry.events));
  const intervals = series
    .flatMap((entry) => entry.intervals)
    .sort(
      (a, b) =>
        b.maxZScore - a.maxZScore ||
        b.deviationRatio - a.deviationRatio ||
        a.service.localeCompare(b.service) ||
        a.metric.localeCompare(b.metric) ||
        a.startTimestamp.localeCompare(b.startTimestamp),
    );

  const totalPoints = series.reduce((sum, entry) => sum + entry.pointAnalyses.length, 0);
  const anomalousPoints = series.reduce(
    (sum, entry) => sum + entry.pointAnalyses.filter((point) => point.isAnomalous).length,
    0,
  );

  return {
    series,
    intervals,
    totalPoints,
    anomalousPoints,
    filteredNormalPoints: totalPoints - anomalousPoints,
  };
}
