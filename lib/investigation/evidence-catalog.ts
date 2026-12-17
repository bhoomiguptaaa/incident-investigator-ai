import type { EvidenceCatalogItem } from "@/lib/gemini/types";
import { detectAnomalies } from "@/lib/investigation/anomaly-detector";
import type { RetrievedDocument } from "@/lib/retrieval/document-retrieval";
import type { SimilarIncident } from "@/lib/retrieval/similar-incidents";
import type { LogEvent, MetricEvent } from "@/lib/types";

// Caps the per-source-type contribution to the evidence catalog while
// prioritizing diagnostic signal over repeated baseline traffic noise:
// - Logs prioritize severity (fatal > error > warn > info > debug), and
//   reserve slots for distinct templates before repeated baseline info rows
//   so low-count fatal OOM or deploy markers are never dropped.
// - Metrics rank points inside statistically anomalous windows ahead of
//   normal baseline points (see anomaly-detector.ts), keeping anomalous drops
//   and low-scale spikes (error_rate, cache_hit_rate) above steady baseline
//   memory_mb/latency_ms.
const MAX_LOG_EVIDENCE = 40;
const MAX_METRIC_EVIDENCE = 40;
const MAX_DOC_SUMMARY_CHARS = 800;

const LOG_LEVEL_PRIORITY: Record<LogEvent["level"], number> = {
  fatal: 4,
  error: 3,
  warn: 2,
  info: 1,
  debug: 0,
};

function selectLogEvidence(logEvents: LogEvent[]): LogEvent[] {
  const sorted = [...logEvents].sort((a, b) => {
    const levelDiff = LOG_LEVEL_PRIORITY[b.level] - LOG_LEVEL_PRIORITY[a.level];
    if (levelDiff !== 0) return levelDiff;
    return b.count - a.count;
  });

  // First include every non-info event (fatal/error/warn) plus at least one
  // representative of every distinct template so single-occurrence deploy or
  // fatal events are preserved ahead of repeated baseline info noise.
  const selected: LogEvent[] = [];
  const selectedIds = new Set<string>();
  const seenTemplates = new Set<string>();

  for (const event of sorted) {
    if (selected.length >= MAX_LOG_EVIDENCE) break;
    const templateKey = `${event.service}|${event.level}|${event.template}`;
    if (event.level !== "info" || !seenTemplates.has(templateKey)) {
      selected.push(event);
      selectedIds.add(event.id);
      seenTemplates.add(templateKey);
    }
  }

  for (const event of sorted) {
    if (selected.length >= MAX_LOG_EVIDENCE) break;
    if (!selectedIds.has(event.id)) {
      selected.push(event);
      selectedIds.add(event.id);
    }
  }

  return selected;
}

function selectMetricEvidence(metricEvents: MetricEvent[]): MetricEvent[] {
  const detection = detectAnomalies(metricEvents);
  const scored = detection.series.flatMap((series) =>
    series.pointAnalyses.map((point) => ({
      event: point.event,
      isAnomalous: point.isAnomalous,
      zScore: point.zScore,
    })),
  );

  return scored
    .sort((a, b) => {
      if (a.isAnomalous !== b.isAnomalous) return a.isAnomalous ? -1 : 1;
      if (b.zScore !== a.zScore) return b.zScore - a.zScore;
      return Math.abs(b.event.value) - Math.abs(a.event.value);
    })
    .slice(0, MAX_METRIC_EVIDENCE)
    .map((entry) => entry.event);
}

export function buildEvidenceCatalog(
  logEvents: LogEvent[],
  metricEvents: MetricEvent[],
  retrievedDocuments: RetrievedDocument[],
  similarIncidents: SimilarIncident[],
): EvidenceCatalogItem[] {
  const catalog: EvidenceCatalogItem[] = [];

  const cappedLogEvents = selectLogEvidence(logEvents);
  const cappedMetricEvents = selectMetricEvidence(metricEvents);

  cappedLogEvents.forEach((event, index) => {
    catalog.push({
      id: `LOG-${index + 1}`,
      sourceType: "log_event",
      sourceId: event.id,
      summary: `${event.service} [${event.level}] ${event.template} (x${event.count}) at ${event.timestamp}`,
    });
  });

  cappedMetricEvents.forEach((event, index) => {
    catalog.push({
      id: `METRIC-${index + 1}`,
      sourceType: "metric_event",
      sourceId: event.id,
      summary: `${event.service} ${event.metric} = ${event.value} at ${event.timestamp}`,
    });
  });

  retrievedDocuments.forEach((retrieved, index) => {
    const { document } = retrieved;
    catalog.push({
      id: `DOC-${index + 1}`,
      sourceType: "document",
      sourceId: document.id,
      summary: `${document.title}: ${document.body.slice(0, MAX_DOC_SUMMARY_CHARS)}`,
      similarity: retrieved.combinedScore,
    });
  });

  similarIncidents.forEach((similar, index) => {
    // Deliberately excludes rootCauseTruth: a real production system would
    // not have a confirmed-root-cause label on a past incident handed to it
    // as free RAG context, and this app's own UI claims dataset ground
    // truth isn't shown to the model at investigation time -- that claim
    // must actually be true for historical incidents too, not just the one
    // under investigation. Represent past incidents by symptom (title)
    // only, the way a real "similar past incidents" feature would.
    catalog.push({
      id: `INC-${index + 1}`,
      sourceType: "incident",
      sourceId: similar.incident.id,
      summary: `${similar.incident.id}: ${similar.incident.title}`,
      similarity: similar.similarity,
    });
  });

  return catalog;
}
