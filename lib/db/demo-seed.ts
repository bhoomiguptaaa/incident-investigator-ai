import { loadIncidentManifests, type IncidentManifestFile } from "@/lib/dataset/load-incident-manifests";
import { loadRunbookFiles } from "@/lib/documents/load-runbook-files";
import { createMockEmbeddingProvider, createMockLLMProvider } from "@/lib/gemini/mock-provider";
import { runInvestigation } from "@/lib/investigation/pipeline";
import { persistInvestigationResult } from "@/lib/investigation/persist-result";
import { buildHistoricalSummary } from "@/lib/investigation/historical-summary";
import { buildSuccessMetric } from "@/lib/observability/investigation-metrics";
import { seedServiceTopology } from "@/lib/db/auto-seed";
import { FAULT_SLUGS } from "@/simulator/fault-injection/index";
import type { Repository } from "@/lib/db/repository";
import type { DocumentRecord, Incident, IncidentStatus, Severity } from "@/lib/types";

export interface DemoScenarioSpec {
  manifestId: string;
  title: string;
  status: IncidentStatus;
  severity: Severity;
  startedMinutesAgo: number;
  /** Used only for resolved scenarios; active incidents stay unresolved. */
  durationMinutes?: number;
}

/**
 * Five distinct demo scenarios: five different fault types across postgres,
 * redis, checkout-service, and payment-service. Two scenarios are active
 * (SEV1 investigating + SEV2 open) so the dashboard looks live; the rest are
 * resolved with varied realistic titles.
 */
export const DEMO_SCENARIOS: readonly DemoScenarioSpec[] = [
  {
    manifestId: "INC-01-0001",
    title: "Database connection pool exhausted on postgres",
    status: "investigating",
    severity: "sev1",
    startedMinutesAgo: 35,
  },
  {
    manifestId: "INC-02-0046",
    title: "Redis cache cluster unavailable — inventory lookup stampede",
    status: "open",
    severity: "sev2",
    startedMinutesAgo: 12,
  },
  {
    manifestId: "INC-01-0072",
    title: "Bad config deploy causes checkout 5xx regression",
    status: "resolved",
    severity: "sev2",
    startedMinutesAgo: 190,
    durationMinutes: 35,
  },
  {
    manifestId: "INC-01-0055",
    title: "Payment worker queue backlog delays order settlement",
    status: "resolved",
    severity: "sev3",
    startedMinutesAgo: 420,
    durationMinutes: 50,
  },
  {
    manifestId: "INC-02-0028",
    title: "Third-party payment API outage causes checkout timeouts",
    status: "resolved",
    severity: "sev2",
    startedMinutesAgo: 800,
    durationMinutes: 45,
  },
];

export const DEMO_INCIDENT_COUNT = DEMO_SCENARIOS.length;

/** Incident ids used by the earlier demo seed; cleaned up if no longer selected. */
const LEGACY_DEMO_INCIDENT_IDS = [
  "INC-01-0001",
  "INC-01-0002",
  "INC-01-0003",
  "INC-01-0004",
  "INC-01-0005",
];

export interface DemoSeedSummary {
  services: number;
  dependencies: number;
  incidents: number;
  logEvents: number;
  metricEvents: number;
  documents: number;
  analysisRuns: number;
  predictions: number;
  evidence: number;
  recommendations: number;
  metrics: number;
}

function buildDemoManifests(now: Date): IncidentManifestFile[] {
  const allManifests = loadIncidentManifests();
  const byId = new Map(allManifests.map((manifest) => [manifest.incident.id, manifest]));

  return DEMO_SCENARIOS.map((scenario) => {
    const source = byId.get(scenario.manifestId);
    if (!source) {
      throw new Error(`Demo seed manifest ${scenario.manifestId} not found`);
    }

    const newStartedAtMs = now.getTime() - scenario.startedMinutesAgo * 60_000;
    const originalStartedAtMs = new Date(source.incident.startedAt).getTime();
    const deltaMs = newStartedAtMs - originalStartedAtMs;
    const resolvedAt =
      scenario.status === "resolved"
        ? new Date(newStartedAtMs + (scenario.durationMinutes ?? 45) * 60_000).toISOString()
        : null;

    const affectedServices = [
      ...new Set([
        ...source.incident.affectedServices,
        ...(source.manifest.rootService ? [source.manifest.rootService] : []),
      ]),
    ];

    const incident: Incident = {
      ...source.incident,
      title: scenario.title,
      status: scenario.status,
      severity: scenario.severity,
      startedAt: new Date(newStartedAtMs).toISOString(),
      resolvedAt,
      affectedServices,
      ownerId: null,
    };

    const shiftTimestamp = (timestamp: string): string =>
      new Date(new Date(timestamp).getTime() + deltaMs).toISOString();

    return {
      ...source,
      incident,
      logEvents: source.logEvents.map((event) => ({
        ...event,
        timestamp: shiftTimestamp(event.timestamp),
      })),
      metricEvents: source.metricEvents.map((event) => ({
        ...event,
        timestamp: shiftTimestamp(event.timestamp),
      })),
    };
  });
}

/**
 * Seeds a small, self-contained public demo dataset: service topology, 5
 * varied incidents (2 active, 3 resolved) with their telemetry, embedded
 * runbooks, and one pre-run investigation per incident (ranked root causes,
 * evidence citations, recommendations, and observability metrics).
 *
 * Idempotent: existing demo incidents/telemetry/runs/metrics are replaced
 * through the repository's delete + upsert methods, and rows from the older
 * demo selection are cleaned up, so re-running `npm run seed:demo` never
 * leaves stale duplicates.
 *
 * Always uses the deterministic mock LLM/embedding providers, so seeding
 * never spends Gemini quota and always produces the same cached results.
 * Used by `npm run seed:demo` (for a real Supabase project) and by
 * lib/db/index.ts when DEMO_MODE=true and no Supabase database is configured.
 */
export async function seedDemoDataset(repository: Repository): Promise<DemoSeedSummary> {
  const now = new Date();
  const topology = await seedServiceTopology(repository);
  const manifests = buildDemoManifests(now);
  const desiredIds = new Set(manifests.map((manifest) => manifest.incident.id));

  // Replace previous demo rows cleanly: only prune legacy demo rows when the
  // repository looks like a demo store (not the full 56-incident catalog).
  const existingShared = await repository.listIncidents(null);
  if (existingShared.length <= 10) {
    for (const incident of existingShared) {
      if (LEGACY_DEMO_INCIDENT_IDS.includes(incident.id) && !desiredIds.has(incident.id)) {
        await repository.deleteIncident(incident.id);
        await repository.deleteInvestigationMetricsForIncident(incident.id);
      }
    }
  }

  // Remove every previous observability metric row so re-running the demo
  // seed cleanly replaces the table (no stale incident ids left behind).
  const existingMetrics = await repository.listInvestigationMetrics();
  for (const incidentId of new Set(existingMetrics.map((metric) => metric.incidentId))) {
    await repository.deleteInvestigationMetricsForIncident(incidentId);
  }

  for (const manifest of manifests) {
    await repository.deleteIncident(manifest.incident.id);
    await repository.deleteInvestigationMetricsForIncident(manifest.incident.id);
  }

  let logEventCount = 0;
  let metricEventCount = 0;

  for (const manifest of manifests) {
    await repository.upsertIncident(manifest.incident);
    if (manifest.logEvents.length > 0) {
      await repository.insertLogEvents(manifest.logEvents);
      logEventCount += manifest.logEvents.length;
    }
    if (manifest.metricEvents.length > 0) {
      await repository.insertMetricEvents(manifest.metricEvents);
      metricEventCount += manifest.metricEvents.length;
    }
  }

  const embeddingProvider = createMockEmbeddingProvider();
  const files = loadRunbookFiles();
  const vectors = files.length > 0 ? await embeddingProvider.embed(files.map((f) => `${f.title} ${f.body}`)) : [];
  for (const [i, file] of files.entries()) {
    const document: DocumentRecord = {
      id: file.id,
      title: file.title,
      body: file.body,
      docType: file.docType,
      embedding: vectors[i] ?? null,
    };
    await repository.upsertDocument(document);
  }

  const documents = await repository.listDocuments();
  const llmProvider = createMockLLMProvider();
  const modelName = llmProvider.model ?? llmProvider.name;
  let metricCount = 0;
  let analysisRunCount = 0;
  let predictionCount = 0;
  let evidenceCount = 0;
  let recommendationCount = 0;

  for (const [index, manifest] of manifests.entries()) {
    const [logEvents, metricEvents] = await Promise.all([
      repository.listLogEvents(manifest.incident.id),
      repository.listMetricEvents(manifest.incident.id),
    ]);
    const historicalIncidents = manifests
      .filter((other) => other.incident.id !== manifest.incident.id)
      .map((other) => ({ incident: other.incident, summary: buildHistoricalSummary(other.incident) }));

    const result = await runInvestigation({
      incident: manifest.incident,
      logEvents,
      metricEvents,
      documents,
      historicalIncidents,
      llmProvider,
      embeddingProvider,
      validRootCauses: [...FAULT_SLUGS],
    });

    await persistInvestigationResult(repository, result);
    analysisRunCount += 1;
    predictionCount += result.predictions.length;
    evidenceCount += result.evidence.length;
    recommendationCount += result.recommendations.length;

    const metric = buildSuccessMetric({ incidentId: manifest.incident.id, modelName, result });
    // Stagger seeded demo metric timestamps so the observability table does
    // not show five identical-looking rows.
    metric.createdAt = new Date(now.getTime() - index * 5 * 60_000).toISOString();
    // Direct save (not the best-effort helper): a seed run must fail loudly
    // when the observability table is missing or rejects the row.
    await repository.saveInvestigationMetric(metric);
    metricCount += 1;
  }

  return {
    services: topology.services,
    dependencies: topology.dependencies,
    incidents: manifests.length,
    logEvents: logEventCount,
    metricEvents: metricEventCount,
    documents: files.length,
    analysisRuns: analysisRunCount,
    predictions: predictionCount,
    evidence: evidenceCount,
    recommendations: recommendationCount,
    metrics: metricCount,
  };
}
