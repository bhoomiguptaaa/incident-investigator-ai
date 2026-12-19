import Link from "next/link";
import { getRepository } from "@/lib/db/index";
import {
  computeObservabilitySummary,
  hasMockModelRuns,
  recentInvestigationMetrics,
} from "@/lib/observability/metrics";
import { StatCard } from "@/components/StatCard";
import { formatUtcDateTime } from "@/lib/format/date";
import type { InvestigationMetric } from "@/lib/types";

export const dynamic = "force-dynamic";

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function ms(value: number): string {
  return `${value.toFixed(0)}ms`;
}

function usd(value: number): string {
  if (value === 0) return "$0.00000";
  return `$${value.toFixed(5)}`;
}

export default async function ObservabilityPage() {
  let metrics: InvestigationMetric[] = [];
  let loadFailed = false;
  try {
    const repository = getRepository();
    metrics = await repository.listInvestigationMetrics();
  } catch (error) {
    // Covers missing Supabase env vars, an unreachable database, and an
    // unmigrated investigation_metrics table (0004_observability.sql not run).
    // Log server-side only; never render raw database errors to users.
    console.error("Failed to load investigation metrics:", error);
    loadFailed = true;
  }
  const summary = computeObservabilitySummary(metrics);
  const recent = recentInvestigationMetrics(metrics, 25);
  const mockData = hasMockModelRuns(recent);
  const chronological = [...metrics].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const latencySeries = chronological.map((metric) => metric.latencyMs);
  const costSeries = chronological.map((metric) => metric.estimatedCostUsd);
  const successSeries = chronological.map((metric) => (metric.status === "succeeded" ? 1 : 0));

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-8 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold text-slate-50">Observability</h1>
        <p className="mt-1 text-sm text-slate-400">
          Runtime metrics for investigations run through the API, webhook, and streaming endpoints.
        </p>
      </div>

      {loadFailed ? (
        <div
          role="alert"
          className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200"
        >
          <p className="font-semibold">Could not load investigation metrics.</p>
          <p className="mt-1 text-xs text-red-200/80">
            The metrics store is unavailable. Check that the database is reachable and migrations are applied,
            then{" "}
            <Link href="/observability" className="underline">
              try again
            </Link>
            .
          </p>
        </div>
      ) : null}

      <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <StatCard
          label="Total investigations"
          value={String(summary.totalInvestigations)}
          baseline={`${summary.succeeded} succeeded · ${summary.failed} failed`}
        />
        <StatCard
          label="Success rate"
          value={pct(summary.successRate)}
          hint={`${summary.succeeded} succeeded`}
          sparkline={successSeries.length >= 2 ? successSeries : undefined}
          sparklineLabel="Recent investigation success sequence (1 succeeded, 0 failed)"
        />
        <StatCard label="Failure rate" value={pct(summary.failureRate)} hint={`${summary.failed} failed`} />
        <StatCard
          label="Latency P50 / P95"
          value={`${ms(summary.latencyP50Ms)} / ${ms(summary.latencyP95Ms)}`}
          sparkline={latencySeries.length >= 2 ? latencySeries : undefined}
          sparklineLabel="Recent latency per investigation (oldest to newest)"
        />
      </section>

      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <StatCard
          label="Average tokens / investigation"
          value={Math.round(summary.averageTotalTokens).toLocaleString("en-US")}
          hint={`prompt ${Math.round(summary.averagePromptTokens)} · completion ${Math.round(summary.averageCompletionTokens)} · thinking ${Math.round(summary.averageThinkingTokens)}`}
        />
        <StatCard label="Total estimated cost" value={usd(summary.totalEstimatedCostUsd)} />
        <StatCard
          label="Estimated cost / investigation"
          value={usd(summary.averageEstimatedCostPerInvestigationUsd)}
          sparkline={costSeries.length >= 2 ? costSeries : undefined}
          sparklineLabel="Recent estimated cost per investigation (oldest to newest)"
        />
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
        <h2 className="text-sm font-semibold text-slate-200">Recent investigation logs</h2>
        {mockData ? (
          <div
            role="note"
            className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
          >
            <p className="font-semibold">Mock provider — simulated tokens/cost</p>
            <p className="mt-1 text-xs text-amber-200/80">
              Rows with model <code className="rounded bg-amber-500/15 px-1">mock</code> come from the
              deterministic mock provider (pre-seeded demo runs or a run without <code>GEMINI_API_KEY</code>).
              Their token counts, latency, and estimated cost are simulated for the pipeline demo, not real
              Gemini usage or billing.
            </p>
          </div>
        ) : null}
        {recent.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">
            No investigations have been recorded yet. Run an investigation from an incident page or send an alert
            webhook to populate this dashboard.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-xs text-slate-300">
              <thead className="border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="py-2 pr-4">Time</th>
                  <th className="py-2 pr-4">Incident</th>
                  <th className="py-2 pr-4">Model</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4 text-right">Latency</th>
                  <th className="py-2 pr-4 text-right">Prompt / Output / Thinking</th>
                  <th className="py-2 pr-4 text-right">Total tokens</th>
                  <th className="py-2 pr-4 text-right">Est. cost</th>
                  <th className="py-2">Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {recent.map((metric) => (
                  <tr key={metric.id}>
                    <td className="whitespace-nowrap py-2 pr-4">{formatUtcDateTime(metric.createdAt)}</td>
                    <td className="py-2 pr-4 font-mono text-slate-400">{metric.incidentId}</td>
                    <td className="py-2 pr-4">
                      <span className="text-slate-200">{metric.model}</span>
                      {metric.resolvedModelVersion && metric.resolvedModelVersion !== metric.model ? (
                        <span className="ml-1 text-slate-500">({metric.resolvedModelVersion})</span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-4">
                      <span
                        className={
                          metric.status === "succeeded"
                            ? "rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300"
                            : "rounded bg-red-500/15 px-1.5 py-0.5 text-red-300"
                        }
                      >
                        {metric.status}
                      </span>
                    </td>
                    <td className="py-2 pr-4 text-right">{ms(metric.latencyMs)}</td>
                    <td className="py-2 pr-4 text-right">
                      {Math.round(metric.promptTokens).toLocaleString("en-US")} /{" "}
                      {Math.round(metric.completionTokens).toLocaleString("en-US")} /{" "}
                      {Math.round(metric.thinkingTokens).toLocaleString("en-US")}
                    </td>
                    <td className="py-2 pr-4 text-right">{Math.round(metric.totalTokens).toLocaleString("en-US")}</td>
                    <td className="py-2 pr-4 text-right">{usd(metric.estimatedCostUsd)}</td>
                    <td className="max-w-xs truncate py-2 text-red-300" title={metric.error ?? undefined}>
                      {metric.error ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
