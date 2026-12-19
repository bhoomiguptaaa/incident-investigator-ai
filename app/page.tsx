import Link from "next/link";
import { getRepository } from "@/lib/db/index";
import { getCurrentUser } from "@/lib/auth/server-component-context";
import { readEvaluationReport } from "@/lib/evaluation/report";
import { SEVERITIES, type Incident } from "@/lib/types";
import { IncidentTable } from "@/components/IncidentTable";
import { StatCard } from "@/components/StatCard";
import { SeverityChart } from "@/components/SeverityChart";
import {
  describeReportProvider,
  getDatasetScopeNote,
  getModelComparisonRows,
  getModelHeadline,
  getModelSelectionNote,
  getModelTradeoff,
} from "@/lib/evaluation/insights";

export const dynamic = "force-dynamic";

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

const SEVERITY_ORDER: Record<Incident["severity"], number> = {
  sev1: 0,
  sev2: 1,
  sev3: 2,
  sev4: 3,
};

export default async function HomePage() {
  const repository = getRepository();
  const user = await getCurrentUser();
  let incidents: Incident[] = [];
  let incidentsUnavailable = false;
  try {
    incidents = await repository.listIncidents(user?.id ?? null);
  } catch (error) {
    console.error("Failed to load incidents for dashboard:", error);
    incidentsUnavailable = true;
  }

  const report = readEvaluationReport();
  const headline = report ? getModelHeadline(report) : null;
  const provider = report ? describeReportProvider(report) : null;
  const tradeoff = report ? getModelTradeoff(report) : null;
  const comparisonRows = report ? getModelComparisonRows(report) : [];

  const severityCounts = SEVERITIES.map((severity) => ({
    severity,
    count: incidents.filter((incident) => incident.severity === severity).length,
  }));

  const openCount = incidents.filter((incident) => incident.status !== "resolved").length;
  const investigatingCount = incidents.filter((incident) => incident.status === "investigating").length;
  const resolvedCount = incidents.filter((incident) => incident.status === "resolved").length;
  const statusSeries = [
    incidents.filter((incident) => incident.status === "open").length,
    investigatingCount,
    resolvedCount,
  ];

  const activeIncidents = incidents.filter((incident) => incident.status !== "resolved");
  const featuredIncident =
    [...(activeIncidents.length > 0 ? activeIncidents : incidents)].sort(
      (a, b) =>
        SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
        b.startedAt.localeCompare(a.startedAt),
    )[0] ?? null;

  const recentIncidents = [...incidents]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, 8);

  const top1Series = comparisonRows.map((row) => row.top1Accuracy);
  const evidenceSeries = comparisonRows.map((row) => row.evidenceRecallAt5);

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-8 px-6 py-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-50">Dashboard</h1>
          <p className="mt-1 text-sm text-slate-400">
            AI-assisted root-cause investigation for a simulated production environment.
          </p>
        </div>
        {featuredIncident ? (
          <Link
            href={`/incidents/${featuredIncident.id}`}
            className="inline-flex flex-col rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400"
          >
            <span>Investigate an incident</span>
            <span className="mt-0.5 text-[11px] font-normal text-slate-900/80">
              {featuredIncident.title}
            </span>
          </Link>
        ) : (
          <Link
            href="/incidents"
            className="inline-flex rounded-lg border border-sky-500/50 bg-sky-500/10 px-4 py-2 text-sm font-semibold text-sky-200 transition-colors hover:bg-sky-500/20"
          >
            Browse incidents
          </Link>
        )}
      </div>

      {incidentsUnavailable ? (
        <div
          role="alert"
          className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200"
        >
          <p className="font-semibold">Could not load incidents right now.</p>
          <p className="mt-1 text-xs text-red-200/80">
            The incident store is unavailable. Check the database connection and migrations, then{" "}
            <Link href="/" className="underline">
              retry
            </Link>
            .
          </p>
        </div>
      ) : null}

      <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <StatCard
          label="Total incidents"
          value={String(incidents.length)}
          hint={`${incidents.length} incidents shown; ${report?.datasetSize ?? 56} synthetic incidents used for evaluation`}
          sparkline={severityCounts.map((item) => item.count)}
          sparklineLabel="Severity distribution (SEV1 to SEV4)"
        />
        <StatCard
          label="Open / investigating"
          value={String(openCount)}
          baseline={`${resolvedCount} resolved of ${incidents.length}`}
          sparkline={statusSeries}
          sparklineLabel="Status distribution (open, investigating, resolved)"
        />
        <StatCard
          label="Top-1 accuracy"
          value={headline ? formatPercent(headline.topSummary.top1Accuracy) : "—"}
          hint={
            headline
              ? `${headline.topModel} · n=${headline.topSummary.caseCount} held-out cases`
              : "No evaluation report yet"
          }
          sparkline={top1Series.length >= 2 ? top1Series : undefined}
          sparklineLabel="Top-1 accuracy across benchmarks"
          baseline={
            comparisonRows.length > 0
              ? comparisonRows.map((row) => `${row.label} ${formatPercent(row.top1Accuracy)}`).join(" · ")
              : undefined
          }
        />
        <StatCard
          label="Evidence recall@5"
          value={headline ? formatPercent(headline.topSummary.evidenceRecallAt5) : "—"}
          hint={headline ? headline.topModel : undefined}
          sparkline={evidenceSeries.length >= 2 ? evidenceSeries : undefined}
          sparklineLabel="Evidence recall@5 across benchmarks"
        />
      </section>

      <section className="grid gap-6 lg:grid-cols-3">
        <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-4 lg:col-span-2">
          <h2 className="text-sm font-semibold text-slate-200">Severity breakdown</h2>
          <SeverityChart data={severityCounts} />
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">Evaluation snapshot</h2>
            <Link href="/evaluation" className="text-xs text-sky-400 hover:underline">
              Full report →
            </Link>
          </div>
          {report && headline ? (
            <dl className="mt-3 space-y-3 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-slate-400">Top-1 accuracy ({headline.topModel})</dt>
                <dd className="font-medium text-slate-100">{formatPercent(headline.topSummary.top1Accuracy)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-400">Top-3 accuracy ({headline.topModel})</dt>
                <dd className="font-medium text-slate-100">{formatPercent(headline.topSummary.top3Accuracy)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-400">Evidence recall@5 ({headline.topModel})</dt>
                <dd className="font-medium text-slate-100">{formatPercent(headline.topSummary.evidenceRecallAt5)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-400">Failure rate ({headline.topModel})</dt>
                <dd className="font-medium text-slate-100">{formatPercent(headline.topSummary.failureRate)}</dd>
              </div>
              <p className="border-t border-slate-800 pt-3 text-xs text-slate-400">
                {provider?.label} · n={headline.topSummary.caseCount} held-out test cases.
              </p>
              <p className="text-xs text-slate-500">{getModelSelectionNote(report)}</p>
              <p className="text-xs text-slate-500">{getDatasetScopeNote(report)}</p>
            </dl>
          ) : (
            <p className="mt-3 text-sm text-slate-400">
              No evaluation report yet. Run <code className="text-slate-300">npm run evaluate</code> to generate one.
            </p>
          )}
        </div>
      </section>

      {tradeoff && tradeoff.rows.length > 0 ? (
        <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-200">Model tradeoff: accuracy, latency, cost</h2>
            <Link href="/evaluation" className="text-xs text-sky-400 hover:underline">
              Detail →
            </Link>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[620px] text-left text-xs text-slate-300">
              <thead className="border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="py-2 pr-4">Evaluator</th>
                  <th className="py-2 pr-4 text-right">Top-1</th>
                  <th className="py-2 pr-4 text-right">Top-3</th>
                  <th className="py-2 pr-4 text-right">P50 latency</th>
                  <th className="py-2 text-right">Cost / investigation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {tradeoff.rows.map((row) => (
                  <tr key={row.id}>
                    <td className="py-2 pr-4 font-medium text-slate-100">{row.label}</td>
                    <td className="py-2 pr-4 text-right">{formatPercent(row.top1Accuracy)}</td>
                    <td className="py-2 pr-4 text-right">{formatPercent(row.top3Accuracy)}</td>
                    <td className="py-2 pr-4 text-right">{Math.round(row.latencyP50Ms)}ms</td>
                    <td className="py-2 text-right">
                      {row.estimatedCostPerInvestigationUsd === 0
                        ? "$0.00000"
                        : `$${row.estimatedCostPerInvestigationUsd.toFixed(5)}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">{tradeoff.note}</p>
        </section>
      ) : null}

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-200">Recent incidents</h2>
          <Link href="/incidents" className="text-xs text-sky-400 hover:underline">
            View all →
          </Link>
        </div>
        <IncidentTable incidents={recentIncidents} />
      </section>
    </main>
  );
}
