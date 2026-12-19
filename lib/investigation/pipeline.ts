import { buildIncidentSummary } from "@/lib/investigation/summary";
import { buildEvidenceCatalog } from "@/lib/investigation/evidence-catalog";
import { validateCandidateEvidence } from "@/lib/investigation/evidence-validation";
import { detectAnomalies } from "@/lib/investigation/anomaly-detector";
import {
  buildServiceTopology,
  computeServiceRootCauseWeights,
  formatTopologyPromptBlock,
  rankRootCauseServices,
} from "@/lib/investigation/topology";
import { retrieveHybrid } from "@/lib/retrieval/document-retrieval";
import { findSimilarIncidents } from "@/lib/retrieval/similar-incidents";
import { computeRankingScore } from "@/lib/scoring/ranking-score";
import type { EmbeddingProvider, EvidenceCatalogItem, LLMProvider, TokenUsage } from "@/lib/gemini/types";
import type { InvestigationStreamEvent, StreamCitation } from "@/lib/investigation/stream-events";
import type {
  AnalysisRun,
  DocumentRecord,
  Evidence,
  Incident,
  LogEvent,
  MetricEvent,
  Prediction,
  Recommendation,
  ServiceDependency,
} from "@/lib/types";

export interface RunInvestigationParams {
  incident: Incident;
  logEvents: LogEvent[];
  metricEvents: MetricEvent[];
  documents: DocumentRecord[];
  historicalIncidents: Array<{ incident: Incident; summary: string }>;
  llmProvider: LLMProvider;
  embeddingProvider: EmbeddingProvider;
  promptVersion?: string;
  maxCandidates?: number;
  topKDocuments?: number;
  topKSimilarIncidents?: number;
  /** Forwarded to the LLM provider's generateCandidates() -- see GenerateCandidatesInput. */
  validRootCauses?: string[];
  /**
   * Optional parsed telemetry dependency edges. When omitted or empty, the
   * topology falls back to the static simulator service map.
   */
  dependencies?: ServiceDependency[];
  /**
   * When false, omits topologySupport from the ranking score blend while
   * keeping the prompt topology block intact. Used by Ablation E to measure
   * the topology ranking weight directly.
   */
  topologyRankingEnabled?: boolean;
  /**
   * Optional progressive progress callback. Stages fire in order:
   * telemetry -> context -> hypotheses. The caller emits the final/error
   * events after persistence.
   */
  onEvent?: (event: InvestigationStreamEvent) => void | Promise<void>;
}

export interface CandidateDiagnostics {
  rootCause: string;
  rankingScore: number;
  modelScore: number;
  supportingEvidenceIds: string[];
  contradictingEvidenceIds: string[];
  confirmedEvidenceIds: string[];
  unsupportedCitationCount: number;
}

export interface InvestigationResult {
  analysisRun: AnalysisRun;
  predictions: Prediction[];
  evidence: Evidence[];
  recommendations: Recommendation[];
  evidenceCatalog: EvidenceCatalogItem[];
  candidateDiagnostics: CandidateDiagnostics[];
  requestCount: number;
  tokenUsage: TokenUsage;
  resolvedModelVersions: string[];
}

const EVIDENCE_COVERAGE_TARGET = 4;

function addTokenUsage(acc: TokenUsage, usage?: TokenUsage): void {
  if (!usage) return;
  acc.promptTokens += usage.promptTokens;
  acc.completionTokens += usage.completionTokens;
  acc.thinkingTokens += usage.thinkingTokens;
  acc.totalTokens += usage.totalTokens;
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

const LOG_SIGNAL_WEIGHTS: Record<LogEvent["level"], number> = {
  debug: 0,
  info: 0,
  warn: 1,
  error: 2,
  fatal: 3,
};

/** Per-service fault signal from log severity and anomalous metric windows. */
function computeServiceSignals(logEvents: LogEvent[], metricEvents: MetricEvent[]): Map<string, number> {
  const signals = new Map<string, number>();
  const add = (service: string, value: number) => {
    if (!(value > 0)) return;
    signals.set(service, (signals.get(service) ?? 0) + value);
  };
  for (const event of logEvents) {
    add(event.service, LOG_SIGNAL_WEIGHTS[event.level] * event.count);
  }
  for (const interval of detectAnomalies(metricEvents).intervals) {
    add(interval.service, Math.min(10, interval.maxZScore) * interval.anomalousPoints);
  }
  return signals;
}

export async function runInvestigation(params: RunInvestigationParams): Promise<InvestigationResult> {
  const {
    incident,
    logEvents,
    metricEvents,
    documents,
    historicalIncidents,
    llmProvider,
    embeddingProvider,
    promptVersion = "v1",
    maxCandidates = 3,
    topKDocuments = 5,
    topKSimilarIncidents = 3,
    validRootCauses,
    dependencies,
    topologyRankingEnabled = true,
    onEvent,
  } = params;

  const startedAt = Date.now();
  let requestCount = 0;
  const tokenUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, thinkingTokens: 0, totalTokens: 0 };
  const resolvedModelVersions = new Set<string>();

  const summary = buildIncidentSummary(incident, logEvents, metricEvents);
  const anomalyCount = detectAnomalies(metricEvents).intervals.length;
  await onEvent?.({
    type: "telemetry",
    incidentId: incident.id,
    logEventCount: logEvents.length,
    metricEventCount: metricEvents.length,
    anomalyCount,
    summary,
  });

  // Topology + statistical anomaly signals shape both the RCA prompt and the
  // final ranking so upstream root causes outrank downstream cascade callers.
  const topology = buildServiceTopology(dependencies);
  const serviceSignals = computeServiceSignals(logEvents, metricEvents);
  const rootCauseServiceRanking = rankRootCauseServices(topology, serviceSignals);
  const serviceTopology = formatTopologyPromptBlock(topology, rootCauseServiceRanking);
  const serviceRootCauseWeights = computeServiceRootCauseWeights(topology, serviceSignals);

  const retrievedDocuments = await retrieveHybrid(summary, documents, embeddingProvider, topKDocuments);
  requestCount += 1;

  const similarIncidents = await findSimilarIncidents(
    summary,
    incident.id,
    historicalIncidents,
    embeddingProvider,
    topKSimilarIncidents,
  );
  requestCount += 1;

  const evidenceCatalog = buildEvidenceCatalog(logEvents, metricEvents, retrievedDocuments, similarIncidents);
  await onEvent?.({
    type: "context",
    incidentId: incident.id,
    retrievedDocuments: retrievedDocuments.length,
    similarIncidents: similarIncidents.length,
    evidenceCatalogSize: evidenceCatalog.length,
    rootCauseServices: rootCauseServiceRanking.slice(0, 5).map((entry) => ({
      service: entry.service,
      score: entry.score,
      rank: entry.rank,
    })),
  });

  const candidatesResult = await llmProvider.generateCandidates({
    incidentSummary: summary,
    evidenceCatalog,
    maxCandidates,
    validRootCauses,
    serviceTopology,
  });
  const { candidates } = candidatesResult;
  addTokenUsage(tokenUsage, candidatesResult.usage);
  if (candidatesResult.modelVersion) resolvedModelVersions.add(candidatesResult.modelVersion);
  requestCount += 1;

  const catalogById = new Map(evidenceCatalog.map((item) => [item.id, item]));
  const serviceBySourceKey = new Map<string, string>();
  for (const event of logEvents) serviceBySourceKey.set(`log_event:${event.id}`, event.service);
  for (const event of metricEvents) serviceBySourceKey.set(`metric_event:${event.id}`, event.service);
  const candidateDiagnostics: CandidateDiagnostics[] = [];

  for (const rawCandidate of candidates) {
    const validated = validateCandidateEvidence(rawCandidate, evidenceCatalog);

    const verifyResult = await llmProvider.verifyCandidate({
      incidentSummary: summary,
      candidate: { ...rawCandidate, supportingEvidenceIds: validated.supportingEvidenceIds },
      evidenceCatalog,
    });
    const { confirmedEvidenceIds: rawConfirmedEvidenceIds } = verifyResult;
    addTokenUsage(tokenUsage, verifyResult.usage);
    if (verifyResult.modelVersion) resolvedModelVersions.add(verifyResult.modelVersion);
    requestCount += 1;

    // A verifier can only legitimately *confirm* an ID that was actually
    // cited by the candidate -- it has no basis to introduce a new
    // citation of its own. Without this, a hallucinating or buggy verifier
    // could return IDs that don't exist in the catalog at all, or more IDs
    // than were originally cited, inflating verifierSupport above what it
    // should be (only clamped, not corrected, by clamp01 downstream). This
    // is the same evidence-validation guarantee the initial candidate
    // citations get, applied to the independent verification step too.
    const confirmedEvidenceIds = rawConfirmedEvidenceIds.filter((id) => validated.supportingEvidenceIds.includes(id));

    const citedDocSimilarities = validated.supportingEvidenceIds
      .map((id) => catalogById.get(id))
      .filter((item): item is EvidenceCatalogItem => item?.sourceType === "document")
      .map((item) => item.similarity)
      .filter((value): value is number => typeof value === "number");
    const retrievalSimilarity =
      citedDocSimilarities.length > 0
        ? average(citedDocSimilarities)
        : average(retrievedDocuments.map((d) => d.combinedScore)) * 0.75;

    const citedIncidentSimilarities = validated.supportingEvidenceIds
      .map((id) => catalogById.get(id))
      .filter((item): item is EvidenceCatalogItem => item?.sourceType === "incident")
      .map((item) => item.similarity ?? 0);
    const topHistoricalSimilarity = similarIncidents[0]?.similarity ?? 0;
    const historicalMatch =
      citedIncidentSimilarities.length > 0
        ? 0.5 * topHistoricalSimilarity + 0.5 * Math.max(...citedIncidentSimilarities)
        : topHistoricalSimilarity * 0.8;

    const hardSupportingCount = validated.supportingEvidenceIds.filter((id) => {
      const sourceType = catalogById.get(id)?.sourceType;
      return sourceType === "log_event" || sourceType === "metric_event";
    }).length;
    const docSupportingCount = validated.supportingEvidenceIds.filter(
      (id) => catalogById.get(id)?.sourceType === "document",
    ).length;
    const evidenceCoverage =
      0.75 * Math.min(1, hardSupportingCount / EVIDENCE_COVERAGE_TARGET) + 0.25 * Math.min(1, docSupportingCount);

    const verifierSupport =
      validated.supportingEvidenceIds.length > 0
        ? confirmedEvidenceIds.length / validated.supportingEvidenceIds.length
        : 0;

    // Map cited hard evidence back to services, then weight by whether each
    // service is an upstream fault candidate or a discounted cascade caller.
    const citedServices = new Set<string>();
    for (const id of validated.supportingEvidenceIds) {
      const item = catalogById.get(id);
      if (!item || (item.sourceType !== "log_event" && item.sourceType !== "metric_event")) continue;
      const service = serviceBySourceKey.get(`${item.sourceType}:${item.sourceId}`);
      if (service) citedServices.add(service);
    }
    const citedServiceWeights = [...citedServices]
      .map((service) => serviceRootCauseWeights.get(service))
      .filter((weight): weight is number => typeof weight === "number");
    const topologySupport =
      citedServiceWeights.length > 0 ? Math.max(...citedServiceWeights) : undefined;

    const rankingScore = computeRankingScore({
      evidenceCoverage,
      retrievalSimilarity,
      historicalMatch,
      verifierSupport,
      contradictionCount: validated.contradictingEvidenceIds.length,
      ...(topologyRankingEnabled ? { topologySupport } : {}),
    });

    candidateDiagnostics.push({
      rootCause: rawCandidate.rootCause,
      rankingScore,
      modelScore: rawCandidate.score,
      supportingEvidenceIds: validated.supportingEvidenceIds,
      contradictingEvidenceIds: validated.contradictingEvidenceIds,
      confirmedEvidenceIds,
      unsupportedCitationCount: validated.unsupportedCitationCount,
    });
  }

  // Deterministic tiebreak: rankingScore ties are common (evidenceCoverage
  // saturates at EVIDENCE_COVERAGE_TARGET and historicalMatch/
  // retrievalSimilarity are often near-constant across candidates for the
  // same incident), so relying on Array.prototype.sort's stability alone
  // would make the winning candidate depend on the LLM's emission order
  // rather than on anything measured. Break ties by modelScore (the LLM's
  // own confidence), then by rootCause alphabetically as a final,
  // fully-deterministic fallback.
  candidateDiagnostics.sort((a, b) => {
    if (b.rankingScore !== a.rankingScore) return b.rankingScore - a.rankingScore;
    if (b.modelScore !== a.modelScore) return b.modelScore - a.modelScore;
    return a.rootCause.localeCompare(b.rootCause);
  });

  const finalRootCause = candidateDiagnostics[0]?.rootCause ?? "unknown";

  const hypotheses = candidateDiagnostics.map((diagnostic, index) => ({
    rootCause: diagnostic.rootCause,
    confidence: diagnostic.rankingScore,
    rank: index + 1,
    supportingEvidenceIds: diagnostic.supportingEvidenceIds,
    contradictingEvidenceIds: diagnostic.contradictingEvidenceIds,
  }));
  const citations: StreamCitation[] = candidateDiagnostics.flatMap((diagnostic) => {
    const supporting = diagnostic.supportingEvidenceIds.map((id): StreamCitation | null => {
      const item = catalogById.get(id);
      if (!item) return null;
      return {
        rootCause: diagnostic.rootCause,
        supportType: "supporting",
        sourceType: item.sourceType,
        sourceId: item.sourceId,
        summary: item.summary,
      };
    });
    const contradicting = diagnostic.contradictingEvidenceIds.map((id): StreamCitation | null => {
      const item = catalogById.get(id);
      if (!item) return null;
      return {
        rootCause: diagnostic.rootCause,
        supportType: "contradicting",
        sourceType: item.sourceType,
        sourceId: item.sourceId,
        summary: item.summary,
      };
    });
    return [...supporting, ...contradicting].filter((citation): citation is StreamCitation => citation !== null);
  });
  await onEvent?.({
    type: "hypotheses",
    incidentId: incident.id,
    hypotheses,
    citations,
  });

  const actionsResult = await llmProvider.generateActions({
    incidentSummary: summary,
    finalRootCause,
    evidenceCatalog,
  });
  const { actions } = actionsResult;
  addTokenUsage(tokenUsage, actionsResult.usage);
  if (actionsResult.modelVersion) resolvedModelVersions.add(actionsResult.modelVersion);
  requestCount += 1;

  const analysisRun: AnalysisRun = {
    id: globalThis.crypto.randomUUID(),
    incidentId: incident.id,
    model: llmProvider.model ?? llmProvider.name,
    promptVersion,
    latencyMs: Date.now() - startedAt,
    status: "succeeded",
    createdAt: new Date().toISOString(),
  };

  const predictions: Prediction[] = candidateDiagnostics.map((diagnostic, index) => ({
    id: globalThis.crypto.randomUUID(),
    analysisRunId: analysisRun.id,
    rootCause: diagnostic.rootCause,
    rank: index + 1,
    confidence: diagnostic.rankingScore,
  }));

  const evidence: Evidence[] = predictions.flatMap((prediction, index) => {
    const diagnostic = candidateDiagnostics[index];
    if (!diagnostic) return [];
    const supporting = diagnostic.supportingEvidenceIds.map((catalogId): Evidence | null => {
      const item = catalogById.get(catalogId);
      if (!item) return null;
      return {
        id: globalThis.crypto.randomUUID(),
        predictionId: prediction.id,
        sourceType: item.sourceType,
        sourceId: item.sourceId,
        supportType: "supporting",
      };
    });
    const contradicting = diagnostic.contradictingEvidenceIds.map((catalogId): Evidence | null => {
      const item = catalogById.get(catalogId);
      if (!item) return null;
      return {
        id: globalThis.crypto.randomUUID(),
        predictionId: prediction.id,
        sourceType: item.sourceType,
        sourceId: item.sourceId,
        supportType: "contradicting",
      };
    });
    return [...supporting, ...contradicting].filter((e): e is Evidence => e !== null);
  });

  const recommendations: Recommendation[] = actions.map((action, index) => ({
    id: globalThis.crypto.randomUUID(),
    analysisRunId: analysisRun.id,
    action,
    priority: index + 1,
  }));

  return {
    analysisRun,
    predictions,
    evidence,
    recommendations,
    evidenceCatalog,
    candidateDiagnostics,
    requestCount,
    tokenUsage,
    resolvedModelVersions: [...resolvedModelVersions],
  };
}
