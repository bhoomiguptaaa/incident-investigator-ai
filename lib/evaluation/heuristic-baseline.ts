import { buildEvidenceCatalog } from "@/lib/investigation/evidence-catalog";
import type { EvidenceCatalogItem } from "@/lib/gemini/types";
import type { EvaluationCase } from "@/lib/evaluation/metrics";
import type { IncidentManifestFile } from "@/lib/dataset/load-incident-manifests";
import type { Incident, LogEvent, MetricEvent } from "@/lib/types";

export interface FaultServiceProfile {
  primaryService: string;
  downstreamServices: string[];
}

/**
 * Static service-ownership map derived from the service topology
 * (simulator/services/graph.ts and data/runbooks/service-*.md).
 * Intentionally contains no log templates, metric names, or fault keywords:
 * this baseline ranks candidate root causes strictly from per-service
 * raw error and metric-anomaly counts.
 */
export const FAULT_SERVICE_PROFILES: Record<string, FaultServiceProfile> = {
  db_connection_pool_exhaustion: { primaryService: "postgres", downstreamServices: ["payment-service", "checkout-service"] },
  db_slow_query: { primaryService: "postgres", downstreamServices: ["checkout-service"] },
  memory_leak: { primaryService: "payment-service", downstreamServices: ["checkout-service"] },
  dependency_timeout: { primaryService: "payment-service", downstreamServices: ["checkout-service"] },
  cpu_spike: { primaryService: "inventory-service", downstreamServices: ["checkout-service"] },
  redis_unavailable: { primaryService: "redis", downstreamServices: ["inventory-service", "postgres"] },
  worker_backlog: { primaryService: "payment-service", downstreamServices: [] },
  bad_config_deploy: { primaryService: "checkout-service", downstreamServices: ["payment-service"] },
};

const LOG_SEVERITY_WEIGHTS: Record<LogEvent["level"], number> = {
  debug: 0,
  info: 0,
  warn: 1,
  error: 2,
  fatal: 3,
};

const DOWNSTREAM_SIGNAL_WEIGHT = 0.25;
const MIN_SERIES_POINTS = 4;
const METRIC_DEVIATION_RATIO = 0.6;
const METRIC_DEVIATION_FLOOR = 1.0;

export interface ServiceSignalCounts {
  service: string;
  logErrorCount: number;
  logWarnCount: number;
  weightedLogScore: number;
  metricAnomalyCount: number;
  totalAnomalyScore: number;
}

export interface HeuristicPrediction {
  rootCause: string;
  score: number;
  supportingEvidenceIds: string[];
}

export interface HeuristicBaselineInput {
  incident: Incident;
  logEvents: LogEvent[];
  metricEvents: MetricEvent[];
  validRootCauses?: string[];
}

export interface HeuristicBaselineResult {
  predictions: HeuristicPrediction[];
  evidenceCatalog: EvidenceCatalogItem[];
  citedEvidenceIds: string[];
  hadTopRankTie: boolean;
  latencyMs: number;
  serviceCounts: ServiceSignalCounts[];
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function ensureServiceCounts(map: Map<string, ServiceSignalCounts>, service: string): ServiceSignalCounts {
  const existing = map.get(service);
  if (existing) return existing;
  const created: ServiceSignalCounts = {
    service,
    logErrorCount: 0,
    logWarnCount: 0,
    weightedLogScore: 0,
    metricAnomalyCount: 0,
    totalAnomalyScore: 0,
  };
  map.set(service, created);
  return created;
}

export function computeServiceSignalCounts(logEvents: LogEvent[], metricEvents: MetricEvent[]): ServiceSignalCounts[] {
  const byService = new Map<string, ServiceSignalCounts>();

  for (const event of logEvents) {
    const entry = ensureServiceCounts(byService, event.service);
    if (event.level === "error" || event.level === "fatal") {
      entry.logErrorCount += event.count;
    } else if (event.level === "warn") {
      entry.logWarnCount += event.count;
    }
    entry.weightedLogScore += LOG_SEVERITY_WEIGHTS[event.level] * event.count;
  }

  const seriesMap = new Map<string, MetricEvent[]>();
  for (const event of metricEvents) {
    const key = `${event.service}|${event.metric}`;
    const series = seriesMap.get(key) ?? [];
    series.push(event);
    seriesMap.set(key, series);
  }

  for (const series of seriesMap.values()) {
    series.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    if (series.length < MIN_SERIES_POINTS) continue;

    const baselineWindowSize = Math.min(3, Math.max(1, Math.floor(series.length / 4)));
    const baseline = median(series.slice(0, baselineWindowSize).map((point) => point.value));
    const threshold = Math.max(METRIC_DEVIATION_RATIO * Math.abs(baseline), METRIC_DEVIATION_FLOOR);
    const anomalies = series.filter((point) => Math.abs(point.value - baseline) > threshold).length;

    if (anomalies > 0) {
      const entry = ensureServiceCounts(byService, series[0]!.service);
      entry.metricAnomalyCount += anomalies;
    }
  }

  for (const entry of byService.values()) {
    entry.totalAnomalyScore = entry.weightedLogScore + entry.metricAnomalyCount;
  }

  return [...byService.values()].sort((a, b) => b.totalAnomalyScore - a.totalAnomalyScore);
}

function selectSupportingCatalogIds(
  catalog: EvidenceCatalogItem[],
  services: string[],
  limit = 5,
): string[] {
  const serviceSet = new Set(services);
  return catalog
    .filter((item) => {
      const servicePrefix = item.summary.split(" ")[0] ?? "";
      return serviceSet.has(servicePrefix);
    })
    .slice(0, limit)
    .map((item) => item.id);
}

export function runHeuristicBaseline(input: HeuristicBaselineInput): HeuristicBaselineResult {
  const startedAt = Date.now();
  const serviceCounts = computeServiceSignalCounts(input.logEvents, input.metricEvents);
  const scoreByService = new Map(serviceCounts.map((entry) => [entry.service, entry.totalAnomalyScore]));

  const evidenceCatalog = buildEvidenceCatalog(input.logEvents, input.metricEvents, [], []);
  const candidateFaults = input.validRootCauses ?? Object.keys(FAULT_SERVICE_PROFILES);

  const scored = candidateFaults
    .map((rootCause) => {
      const profile = FAULT_SERVICE_PROFILES[rootCause];
      if (!profile) {
        return { rootCause, score: 0, services: [] as string[] };
      }
      const primaryScore = scoreByService.get(profile.primaryService) ?? 0;
      const downstreamScore = profile.downstreamServices.reduce(
        (sum, service) => sum + (scoreByService.get(service) ?? 0),
        0,
      );
      return {
        rootCause,
        score: primaryScore + DOWNSTREAM_SIGNAL_WEIGHT * downstreamScore,
        services: [profile.primaryService, ...profile.downstreamServices],
      };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.rootCause.localeCompare(b.rootCause);
    });

  const predictions: HeuristicPrediction[] = scored.map((entry) => ({
    rootCause: entry.rootCause,
    score: entry.score,
    supportingEvidenceIds: selectSupportingCatalogIds(evidenceCatalog, entry.services),
  }));

  const top = predictions[0];
  const hadTopRankTie = top !== undefined && predictions.some((candidate) => candidate !== top && candidate.score === top.score);

  return {
    predictions,
    evidenceCatalog,
    citedEvidenceIds: top?.supportingEvidenceIds ?? [],
    hadTopRankTie,
    latencyMs: Date.now() - startedAt,
    serviceCounts,
  };
}

export function evaluateHeuristicCase(manifest: IncidentManifestFile): EvaluationCase {
  if (manifest.incident.rootCauseTruth === null) {
    throw new Error(`Incident ${manifest.incident.id} has no rootCauseTruth`);
  }
  const result = runHeuristicBaseline({
    incident: manifest.incident,
    logEvents: manifest.logEvents,
    metricEvents: manifest.metricEvents,
  });

  const catalogById = new Map(result.evidenceCatalog.map((item) => [item.id, item]));
  const citedSummaries = result.citedEvidenceIds
    .map((id) => catalogById.get(id)?.summary)
    .filter((summary): summary is string => typeof summary === "string");

  return {
    incidentId: manifest.incident.id,
    faultTruth: manifest.incident.rootCauseTruth,
    predictedRootCauses: result.predictions.slice(0, 3).map((p) => p.rootCause),
    expectedEvidenceTags: manifest.manifest.expectedEvidence,
    evidenceCatalogSummaries: result.evidenceCatalog.map((e) => e.summary),
    citedEvidenceSummaries: citedSummaries,
    citedEvidenceCount: result.citedEvidenceIds.length,
    unsupportedCitationCount: 0,
    latencyMs: result.latencyMs,
    requestCount: 0,
    failed: false,
    hadTopRankTie: result.hadTopRankTie,
    promptTokens: 0,
    completionTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
  };
}
