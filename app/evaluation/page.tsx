import { readEvaluationReport, type EvaluationReport } from "@/lib/evaluation/report";
import {
  describeReportProvider,
  getAblationCaptions,
  getDatasetScopeNote,
  getEvaluationNotes,
  getEvaluationTakeaway,
  getFailureRateContext,
  getLatencyContext,
  getModelComparisonRows,
  getModelHeadline,
  getModelSelectionNote,
  getModelTradeoff,
} from "@/lib/evaluation/insights";
import { formatUtcDateTime } from "@/lib/format/date";
import { StatCard } from "@/components/StatCard";
import { PairedBarChart } from "@/components/PairedBarChart";
import { AccuracyBarChart } from "@/components/AccuracyBarChart";
import { ModelCostLatencyChart } from "@/components/ModelCostLatencyChart";

export const dynamic = "force-dynamic";

type EvaluationSummary = EvaluationReport["primary"];

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function ms(value: number): string {
  return `${value.toFixed(0)}ms`;
}

function usd(value: number | undefined): string {
  const n = value ?? 0;
  return `$${n.toFixed(5)}`;
}

function SummaryComparisonChart({
  title,
  before,
  after,
  beforeLabel,
  afterLabel,
  caption,
}: {
  title: string;
  before: EvaluationSummary;
  after: EvaluationSummary;
  beforeLabel: string;
  afterLabel: string;
  caption: string;
}) {
  const data = [
    { metric: "Top-1 acc.", before: before.top1Accuracy, after: after.top1Accuracy },
    { metric: "Top-3 acc.", before: before.top3Accuracy, after: after.top3Accuracy },
    { metric: "Evidence recall@5", before: before.evidenceRecallAt5, after: after.evidenceRecallAt5 },
  ];

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
      <h3 className="text-sm font-semibold text-slate-200">{title}</h3>
      <PairedBarChart data={data} beforeLabel={beforeLabel} afterLabel={afterLabel} />
      <p className="mt-2 text-xs leading-relaxed text-slate-400">{caption}</p>
    </div>
  );
}

export default function EvaluationPage() {
  const report = readEvaluationReport();

  if (!report) {
    return (
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-16 text-center">
        <h1 className="text-2xl font-semibold text-slate-50">Evaluation</h1>
        <p className="text-sm text-slate-400">
          No evaluation report is available yet. Generate one by running{" "}
          <code className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">npm run evaluate</code> from the
          project root, which freezes a held-out test split and writes{" "}
          <code className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">data/evaluation-report.json</code>.
        </p>
      </main>
    );
  }

  const { primary, ablations } = report;
  const provider = describeReportProvider(report);
  const headline = getModelHeadline(report);
  const captions = getAblationCaptions(report);
  const comparisonRows = getModelComparisonRows(report);
  const tradeoff = getModelTradeoff(report);
  const notes = getEvaluationNotes(report);

  const topKData = [
    { metric: "Top-1 accuracy", value: primary.top1Accuracy },
    { metric: "Top-3 accuracy", value: primary.top3Accuracy },
    { metric: "Evidence recall@5", value: primary.evidenceRecallAt5 },
  ];

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-8 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold text-slate-50">Evaluation</h1>
        <p className="mt-1 text-sm text-slate-400">
          {report.model} · {report.embeddingModel} embeddings · {report.datasetSize} incidents ({report.splitCounts.dev}{" "}
          dev / {report.splitCounts.validation} validation / {report.splitCounts.test} test) · generated{" "}
          {formatUtcDateTime(report.generatedAt)}
        </p>
        <p className="mt-2 inline-flex items-center gap-2 rounded-full border border-sky-500/40 bg-sky-500/10 px-3 py-1 text-xs font-medium text-sky-200">
          {provider.label}
        </p>
      </div>

      <div className="flex flex-col gap-1.5 rounded-lg border border-slate-800 bg-slate-900/40 px-4 py-3 text-xs leading-relaxed text-slate-300">
        <p>
          {provider.note} {getDatasetScopeNote(report)}
        </p>
        {!headline.sameModel ? <p className="text-sky-200">{getModelSelectionNote(report)}</p> : null}
        {notes[0] ? <p className="text-amber-200/90">{notes[0]}</p> : null}
      </div>

      <section>
        <h2 className="mb-3 text-sm font-semibold text-slate-200">
          Primary ablation arm: {report.model}
        </h2>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <StatCard
            label="Top-1 accuracy"
            value={pct(primary.top1Accuracy)}
            hint={`n=${primary.caseCount} test cases · ${report.model}`}
            baseline={`Benchmarks: ${comparisonRows.map((row) => `${row.label} ${pct(row.top1Accuracy)}`).join(" · ")}`}
          />
          <StatCard label="Top-3 accuracy" value={pct(primary.top3Accuracy)} baseline={`${report.model} primary ablation arm`} />
          <StatCard label="Evidence recall@5" value={pct(primary.evidenceRecallAt5)} />
          <StatCard label="Unsupported evidence rate" value={pct(primary.unsupportedEvidenceRate)} />
          <StatCard label="Latency P50" value={ms(primary.latencyP50Ms)} />
          <StatCard label="Latency P95" value={ms(primary.latencyP95Ms)} />
          <StatCard label="Requests / investigation" value={primary.averageRequestsPerInvestigation.toFixed(1)} />
          <StatCard label="Failure rate" value={pct(primary.failureRate)} hint={`${Math.round(primary.failureRate * primary.caseCount)} failed of ${primary.caseCount}`} />
        </div>
        <p className="mt-4 rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-sm text-sky-100">
          {getEvaluationTakeaway(report)}
        </p>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs leading-relaxed text-amber-100">
          <p className="font-semibold uppercase tracking-wide text-amber-300">Failure rate context</p>
          <p className="mt-1">{getFailureRateContext(report)}</p>
        </div>
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs leading-relaxed text-amber-100">
          <p className="font-semibold uppercase tracking-wide text-amber-300">P95 latency context</p>
          <p className="mt-1">{getLatencyContext(report)}</p>
        </div>
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
        <h2 className="text-sm font-semibold text-slate-200">Accuracy vs. evidence recall</h2>
        <AccuracyBarChart data={topKData} />
      </section>

      {comparisonRows.length > 0 ? (
        <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
          <h2 className="text-sm font-semibold text-slate-200">Latency &amp; cost comparison</h2>
          <p className="mt-1 text-xs text-slate-400">
            P50 latency (left axis, ms) and estimated cost per investigation (right axis, USD) from the committed report.
          </p>
          <div className="mt-3">
            <ModelCostLatencyChart data={comparisonRows} />
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">{tradeoff.note}</p>
          <p className="mt-1 text-xs leading-relaxed text-amber-200/80">
            * Reported gemini-2.5-flash cost ($0.00295/investigation) uses the requested gemini-2.5-flash
            rate. Re-pricing the same average tokens at the resolved gemini-3.5-flash-lite backend rates in
            lib/gemini/pricing.ts yields ~$0.00638/investigation.
          </p>
        </section>
      ) : null}

      {report.benchmarks && report.benchmarks.length > 0 ? (
        <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
          <h2 className="text-sm font-semibold text-slate-200">Model &amp; heuristic baseline comparison</h2>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs text-slate-300">
              <thead className="border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="py-2 pr-4">Evaluator</th>
                  <th className="py-2 pr-4 text-right">Top-1</th>
                  <th className="py-2 pr-4 text-right">Top-3</th>
                  <th className="py-2 pr-4 text-right">Evidence recall</th>
                  <th className="py-2 pr-4 text-right">P50 / P95 latency</th>
                  <th className="py-2 pr-4 text-right">Avg tokens</th>
                  <th className="py-2 text-right">Est. cost / inv</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {report.benchmarks.map((entry) => (
                  <tr key={entry.id}>
                    <td className="py-2 pr-4 font-medium text-slate-100">
                      {entry.label}
                      {entry.id === report.model ? (
                        <span className="ml-1.5 text-slate-500">(primary ablation arm)</span>
                      ) : entry.id === headline.topModel && !headline.sameModel ? (
                        <span className="ml-1.5 text-emerald-400">(top accuracy)</span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-4 text-right">{pct(entry.summary.top1Accuracy)}</td>
                    <td className="py-2 pr-4 text-right">{pct(entry.summary.top3Accuracy)}</td>
                    <td className="py-2 pr-4 text-right">{pct(entry.summary.evidenceRecallAt5)}</td>
                    <td className="py-2 pr-4 text-right">
                      {ms(entry.summary.latencyP50Ms)} / {ms(entry.summary.latencyP95Ms)}
                    </td>
                    <td className="py-2 pr-4 text-right">
                      {Math.round(entry.summary.averageTotalTokensPerInvestigation ?? 0).toLocaleString()}
                    </td>
                    <td className="py-2 text-right">
                      {usd(entry.summary.estimatedCostPerInvestigationUsd)}
                      {entry.resolvedModelVersions?.some((version) => version !== entry.model) ? (
                        <span
                          title="Reported at the requested model rate; re-pricing at the resolved backend rate gives ~$0.00638/investigation."
                          className="ml-0.5 text-amber-300"
                        >
                          *
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="flex flex-col gap-6">
        <h2 className="text-lg font-semibold text-slate-100">Ablation experiments</h2>

        <SummaryComparisonChart
          title="A. Retrieval vs. no retrieval"
          before={ablations.a_retrieval_vs_no_retrieval.withoutRetrieval}
          after={ablations.a_retrieval_vs_no_retrieval.withRetrieval}
          beforeLabel="No retrieval"
          afterLabel="With retrieval"
          caption={captions.a}
        />

        <SummaryComparisonChart
          title="B. Historical incidents vs. none"
          before={ablations.b_history_vs_no_history.withoutHistory}
          after={ablations.b_history_vs_no_history.withHistory}
          beforeLabel="No history"
          afterLabel="With history"
          caption={captions.b}
        />

        <div className="grid gap-6 sm:grid-cols-2">
          <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
            <h3 className="text-sm font-semibold text-slate-200">C. Ranking score vs. raw model score</h3>
            <p className="mt-1 text-xs text-slate-500">Top-1 accuracy when ranking candidates by each method.</p>
            <PairedBarChart
              data={[
                {
                  metric: "Top-1 accuracy",
                  before: ablations.c_ranking_score_vs_model_score.modelScoreTop1Accuracy,
                  after: ablations.c_ranking_score_vs_model_score.rankingScoreTop1Accuracy,
                },
              ]}
              beforeLabel="Model score"
              afterLabel="Ranking score"
            />
            <p className="mt-2 text-xs leading-relaxed text-slate-400">{captions.c}</p>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
            <h3 className="text-sm font-semibold text-slate-200">D. Vector-only vs. hybrid retrieval</h3>
            <p className="mt-1 text-xs text-slate-500">Top-1 runbook match rate for each retrieval strategy.</p>
            <PairedBarChart
              data={[
                {
                  metric: "Runbook match rate",
                  before: ablations.d_vector_only_vs_hybrid_retrieval.vectorOnlyTop1RunbookMatchRate,
                  after: ablations.d_vector_only_vs_hybrid_retrieval.hybridTop1RunbookMatchRate,
                },
              ]}
              beforeLabel="Vector only"
              afterLabel="Hybrid"
            />
            <p className="mt-2 text-xs leading-relaxed text-slate-400">{captions.d}</p>
          </div>
        </div>
      </section>

      {notes.length > 0 ? (
        <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
          <h2 className="text-sm font-semibold text-slate-200">Notes</h2>
          <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-sm text-slate-400">
            {notes.map((note, index) => (
              <li key={index}>{note}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
