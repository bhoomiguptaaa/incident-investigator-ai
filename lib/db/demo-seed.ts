import { loadIncidentManifests } from "@/lib/dataset/load-incident-manifests";
import { loadRunbookFiles } from "@/lib/documents/load-runbook-files";
import { createMockEmbeddingProvider, createMockLLMProvider } from "@/lib/gemini/mock-provider";
import { runInvestigation } from "@/lib/investigation/pipeline";
import { persistInvestigationResult } from "@/lib/investigation/persist-result";
import { buildHistoricalSummary } from "@/lib/investigation/historical-summary";
import { buildSuccessMetric, saveInvestigationMetricSafely } from "@/lib/observability/investigation-metrics";
import { seedServiceTopology } from "@/lib/db/auto-seed";
import { FAULT_SLUGS } from "@/simulator/fault-injection/index";
import type { Repository } from "@/lib/db/repository";
import type { DocumentRecord } from "@/lib/types";

export const DEMO_INCIDENT_COUNT = 5;

export interface DemoSeedSummary {
  services: number;
  dependencies: number;
  incidents: number;
  logEvents: number;
  metricEvents: number;
  documents: number;
  metrics: number;
}

/**
 * Seeds a small, self-contained public demo dataset: service topology, 5
 * incidents with their telemetry, embedded runbooks, and one pre-run
 * investigation per incident (ranked root causes, evidence citations,
 * recommendations, and observability metrics).
 *
 * Always uses the deterministic mock LLM/embedding providers, so seeding
 * never spends Gemini quota and always produces the same cached results.
 * Used by `npm run seed:demo` (for a real Supabase project) and by
 * lib/db/index.ts when DEMO_MODE=true and no Supabase database is configured.
 */
export async function seedDemoDataset(repository: Repository): Promise<DemoSeedSummary> {
  const topology = await seedServiceTopology(repository);
  const manifests = loadIncidentManifests().slice(0, DEMO_INCIDENT_COUNT);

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
    const metric = buildSuccessMetric({ incidentId: manifest.incident.id, modelName, result });
    // Stagger seeded demo metric timestamps so the observability table does
    // not show five identical-looking rows.
    metric.createdAt = new Date(Date.now() - index * 5 * 60_000).toISOString();
    await saveInvestigationMetricSafely(repository, metric);
    metricCount += 1;
  }

  return {
    services: topology.services,
    dependencies: topology.dependencies,
    incidents: manifests.length,
    logEvents: logEventCount,
    metricEvents: metricEventCount,
    documents: files.length,
    metrics: metricCount,
  };
}
