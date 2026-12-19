import Link from "next/link";
import { notFound } from "next/navigation";
import { getRepository } from "@/lib/db/index";
import { getCurrentUser } from "@/lib/auth/server-component-context";
import { buildTimeline } from "@/lib/investigation/timeline";
import {
  buildServiceTopology,
  computeServiceSignals,
  rankRootCauseServices,
  resolveFaultingServices,
} from "@/lib/investigation/topology";
import { formatResolutionDuration } from "@/lib/investigation/rca-view";
import { getEmbeddingProvider } from "@/lib/gemini/index";
import { isDemoMode } from "@/lib/config/demo-mode";
import { buildHistoricalSummary } from "@/lib/investigation/historical-summary";
import { findSimilarIncidentsDetailed, type SimilarIncident } from "@/lib/retrieval/similar-incidents";
import { SeverityBadge } from "@/components/SeverityBadge";
import { StatusBadge } from "@/components/StatusBadge";
import { Timeline } from "@/components/Timeline";
import { InvestigatePanel } from "@/components/InvestigatePanel";
import { PreviousInvestigation } from "@/components/PreviousInvestigation";
import { StickyIncidentHeader } from "@/components/StickyIncidentHeader";
import { ServiceDependencyStrip } from "@/components/ServiceDependencyStrip";
import { SimilarIncidentsPreview } from "@/components/SimilarIncidentsPreview";
import { IncidentEvidenceProvider } from "@/components/IncidentEvidenceContext";
import { formatUtcDateTime } from "@/lib/format/date";
import type { Evidence, Prediction, Recommendation } from "@/lib/types";

export const dynamic = "force-dynamic";

const GROUND_TRUTH_HELP =
  "Dataset ground truth for this incident (for demo/eval purposes — never included in this incident's own investigation prompt). Historical incidents referenced during retrieval are represented to the model by title only, never by their confirmed root cause.";

export default async function IncidentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const repository = getRepository();
  const user = await getCurrentUser();
  const incident = await repository.getIncident(id, user?.id ?? null);

  if (!incident) {
    notFound();
  }

  const [logEvents, metricEvents, serviceDependencies, allIncidents] = await Promise.all([
    repository.listLogEvents(incident.id),
    repository.listMetricEvents(incident.id),
    repository.listServiceDependencies(),
    repository.listIncidents(user?.id ?? null),
  ]);
  const timeline = buildTimeline(logEvents, metricEvents);

  const topology = buildServiceTopology(serviceDependencies);
  const serviceRanking = rankRootCauseServices(
    topology,
    computeServiceSignals(logEvents, metricEvents),
  );
  const faultingServices = resolveFaultingServices({ incident, topology, ranking: serviceRanking });
  const embeddingProvider = getEmbeddingProvider();
  const preferredTimelineServices = [...new Set([...faultingServices, ...incident.affectedServices])];

  let similarIncidents: SimilarIncident[] = [];
  let usedMockEmbeddings =
    isDemoMode() || embeddingProvider.name === "mock" || Boolean(embeddingProvider.fallbackReason);
  try {
    const similarResult = await findSimilarIncidentsDetailed(
      buildHistoricalSummary(incident),
      incident.id,
      allIncidents.map((other) => ({ incident: other, summary: buildHistoricalSummary(other) })),
      embeddingProvider,
      3,
    );
    similarIncidents = similarResult.similar;
    usedMockEmbeddings =
      similarResult.usedMockEmbeddings ||
      embeddingProvider.name === "mock" ||
      Boolean(embeddingProvider.fallbackReason);
  } catch (similarError) {
    console.error("Failed to load similar incidents preview:", similarError);
  }

  const latestRun = await repository.getLatestAnalysisRun(incident.id);
  let previousPredictions: Prediction[] = [];
  let previousRecommendations: Recommendation[] = [];
  let previousEvidence: Evidence[] = [];
  if (latestRun && latestRun.status === "succeeded") {
    previousPredictions = await repository.getPredictionsForRun(latestRun.id);
    const [recommendations, ...evidenceLists] = await Promise.all([
      repository.getRecommendationsForRun(latestRun.id),
      ...previousPredictions.map((prediction) => repository.getEvidenceForPrediction(prediction.id)),
    ]);
    previousRecommendations = recommendations;
    previousEvidence = evidenceLists.flat();
  }
  const hasPreviousRun = Boolean(latestRun && latestRun.status === "succeeded" && previousPredictions.length > 0);

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-8 px-6 py-10">
      <StickyIncidentHeader
        incidentId={incident.id}
        title={incident.title}
        severity={incident.severity}
        status={incident.status}
        hasPreviousRun={hasPreviousRun}
      />

      <div id="incident-hero">
        <Link href="/incidents" className="text-xs text-sky-400 hover:underline">
          ← Back to incidents
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-slate-50">{incident.title}</h1>
            <p className="mt-1 font-mono text-xs text-slate-500">{incident.id}</p>
          </div>
          <div className="flex items-center gap-2">
            <SeverityBadge severity={incident.severity} />
            <StatusBadge status={incident.status} />
          </div>
        </div>
      </div>

      <section className="grid grid-cols-2 gap-4 sm:grid-cols-5">
        <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
          <div className="text-xs uppercase tracking-wide text-slate-400">Started</div>
          <div className="mt-1 whitespace-nowrap text-[11px] text-slate-100 sm:text-xs">
            {formatUtcDateTime(incident.startedAt)}
          </div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
          <div className="text-xs uppercase tracking-wide text-slate-400">Resolved</div>
          <div className="mt-1 whitespace-nowrap text-[11px] text-slate-100 sm:text-xs">
            {formatUtcDateTime(incident.resolvedAt)}
          </div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
          <div className="text-xs uppercase tracking-wide text-slate-400">Duration</div>
          <div className="mt-1 text-sm font-semibold text-slate-100">
            {formatResolutionDuration(incident.startedAt, incident.resolvedAt)}
          </div>
        </div>
        <div className="col-span-2 rounded-lg border border-slate-800 bg-slate-900/40 p-4">
          <div className="text-xs uppercase tracking-wide text-slate-400">Affected services</div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {incident.affectedServices.length > 0 ? (
              incident.affectedServices.map((service) => (
                <span key={service} className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-200">
                  {service}
                </span>
              ))
            ) : (
              <span className="text-sm text-slate-500">None recorded</span>
            )}
          </div>
        </div>
      </section>

      <ServiceDependencyStrip
        edges={topology.edges}
        affectedServices={incident.affectedServices}
        faultingServices={faultingServices}
      />

      <section className="flex flex-wrap items-center gap-2">
        <span
          title={GROUND_TRUTH_HELP}
          aria-label={`${GROUND_TRUTH_HELP} Ground truth (eval only): ${incident.rootCauseTruth ?? "Not available — real incident, no known ground truth"}`}
          className="inline-flex cursor-help items-center gap-2 rounded-full border border-violet-500/40 bg-violet-500/10 px-3 py-1 text-xs text-violet-200"
        >
          <span className="font-semibold uppercase tracking-wide text-violet-300">
            Ground truth (eval only):
          </span>
          <span>
            {incident.rootCauseTruth ?? "Not available — real incident, no known ground truth"}
          </span>
          <span aria-hidden className="text-violet-300">
            ⓘ
          </span>
        </span>
      </section>

      <IncidentEvidenceProvider>
        <section id="investigation" className="scroll-mt-16">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">Investigation</h2>
            <Link href={`/incidents/${incident.id}/similar`} className="text-xs text-sky-400 hover:underline">
              View similar incidents →
            </Link>
          </div>
          <div className="mb-4 rounded-lg border border-slate-800 bg-slate-900/20 px-4 py-3">
            <SimilarIncidentsPreview
              similar={similarIncidents}
              mockEmbeddings={usedMockEmbeddings}
            />
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900/20 p-5">
            {hasPreviousRun && latestRun ? (
              <PreviousInvestigation
                analysisRun={latestRun}
                predictions={previousPredictions}
                recommendations={previousRecommendations}
                evidence={previousEvidence}
                groundTruth={incident.rootCauseTruth}
              />
            ) : null}
            <InvestigatePanel
              incidentId={incident.id}
              hasPreviousRun={hasPreviousRun}
              groundTruth={incident.rootCauseTruth}
            />
          </div>
        </section>

        <section>
          <h2 className="mb-3 text-sm font-semibold text-slate-200">
            Timeline <span className="font-normal text-slate-500">({timeline.length} events)</span>
          </h2>
          <Timeline entries={timeline} preferredServices={preferredTimelineServices} />
        </section>
      </IncidentEvidenceProvider>
    </main>
  );
}
