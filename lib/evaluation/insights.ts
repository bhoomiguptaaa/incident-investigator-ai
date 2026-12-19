import type { EvaluationBenchmarkEntry, EvaluationReport } from "@/lib/evaluation/report";
import { estimateTokenCostUsd, getModelPricing } from "@/lib/gemini/pricing";

type Summary = EvaluationReport["primary"];

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function pp(value: number): string {
  return `${(Math.abs(value) * 100).toFixed(1)}pp`;
}

function usd(value: number | undefined): string {
  const n = value ?? 0;
  return n === 0 ? "$0.00000" : `$${n.toFixed(5)}`;
}

function casesFor(rate: number, n: number): number {
  return Math.round(rate * n);
}

function perCasePp(n: number): string {
  return n > 0 ? `${(100 / n).toFixed(2)}pp` : "n/a";
}

function findBenchmark(report: EvaluationReport, model: string): EvaluationBenchmarkEntry | undefined {
  return (report.benchmarks ?? []).find((entry) => entry.id === model || entry.model === model);
}

function retryInfo(report: EvaluationReport, model: string): { retries: number; waitSeconds: number } {
  const entry = findBenchmark(report, model);
  return {
    retries: entry?.rateLimitRetries ?? 0,
    waitSeconds: Math.round((entry?.totalRetryWaitMs ?? 0) / 1000),
  };
}

function formatWaitMs(ms: number): string {
  return ms.toLocaleString("en-US");
}

/** Reports retry counts and total retry wait for every LLM arm in the report. */
function describeRetryArms(report: EvaluationReport): string {
  const entries = (report.benchmarks ?? []).filter((entry) => entry.kind === "llm");
  if (entries.length === 0) {
    return "no per-model retry data is present in this report";
  }
  return entries
    .map((entry) => {
      const retries = entry.rateLimitRetries ?? 0;
      const waitMs = entry.totalRetryWaitMs ?? 0;
      const waitSeconds = Math.round(waitMs / 1000);
      return (
        `${entry.model}: ${retries} rate-limit retries totaling ` +
        `${formatWaitMs(waitMs)} ms (${waitSeconds}s wait)`
      );
    })
    .join("; ");
}

export interface ReportProviderInfo {
  kind: "mock" | "gemini" | "other";
  label: string;
  note: string;
}

/** Honest provider classification derived from the report's own model field. */
export function describeReportProvider(report: EvaluationReport): ReportProviderInfo {
  if (report.model === "mock") {
    return {
      kind: "mock",
      label: "Mock-provider baseline",
      note:
        `Deterministic mock provider (model "${report.model}", embeddings "${report.embeddingModel}"). ` +
        "These numbers measure pipeline mechanics, not Gemini diagnostic quality.",
    };
  }
  if (/^gemini/i.test(report.model)) {
    const otherLlms = (report.benchmarks ?? [])
      .filter((entry) => entry.kind === "llm" && entry.id !== report.model && entry.model !== report.model)
      .map((entry) => entry.model);
    const others = otherLlms.length > 0 ? ` (also benchmarks ${otherLlms.join(", ")})` : "";
    return {
      kind: "gemini",
      label: "Real Gemini API run",
      note:
        `Primary ablation model ${report.model}${others}, embeddings ${report.embeddingModel}. ` +
        `Measured on ${report.datasetSize} synthetic incidents, not a general Gemini quality claim. ` +
        "Separate mock-provider results live in data/evaluation-report-mock-216.json.",
    };
  }
  return {
    kind: "other",
    label: `Provider: ${report.model}`,
    note: `Report model "${report.model}" with embeddings "${report.embeddingModel}".`,
  };
}

/** Single-prefix provider summary for About and similar pages (no duplicate label). */
export function formatReportProviderSummary(info: ReportProviderInfo): string {
  const prefix = `${info.label}:`;
  const note = info.note.trim();
  return note.startsWith(prefix) ? note : `${info.label}: ${note}`;
}

/**
 * Report notes with unverified model names removed. `gemini-3.6-flash` is a
 * real ID used by this repo; "Gemini 4 Pro" was an unverified display name.
 */
export function getEvaluationNotes(report: EvaluationReport): string[] {
  return report.notes.map((note) =>
    note
      .replace(/Pro preview \/ Gemini 4 Pro tiers/g, "Other Pro-tier preview models")
      .replace(/Gemini 4 Pro/g, "an unverified Pro-tier model"),
  );
}

export interface ModelHeadline {
  topModel: string;
  topSummary: Summary;
  topEntry: EvaluationBenchmarkEntry | null;
  primaryModel: string;
  primarySummary: Summary;
  sameModel: boolean;
}

/** Picks the highest Top-1 accuracy LLM benchmark in the report. */
export function getTopAccuracyBenchmark(report: EvaluationReport): EvaluationBenchmarkEntry | null {
  const llms = (report.benchmarks ?? []).filter((entry) => entry.kind === "llm");
  if (llms.length === 0) return null;
  return [...llms].sort((a, b) => {
    if (b.summary.top1Accuracy !== a.summary.top1Accuracy) {
      return b.summary.top1Accuracy - a.summary.top1Accuracy;
    }
    return b.summary.top3Accuracy - a.summary.top3Accuracy;
  })[0]!;
}

export function getModelHeadline(report: EvaluationReport): ModelHeadline {
  const top = getTopAccuracyBenchmark(report);
  const primaryEntry = findBenchmark(report, report.model);
  const primarySummary = primaryEntry?.summary ?? report.primary;
  if (!top || top.id === report.model) {
    return {
      topModel: report.model,
      topSummary: primarySummary,
      topEntry: primaryEntry ?? null,
      primaryModel: report.model,
      primarySummary,
      sameModel: true,
    };
  }
  return {
    topModel: top.model,
    topSummary: top.summary,
    topEntry: top,
    primaryModel: report.model,
    primarySummary,
    sameModel: false,
  };
}

/** Notes when the top model's resolved backend differs from its requested id. */
function getResolvedBackendNote(headline: ModelHeadline): string {
  const entry = headline.topEntry;
  const resolved = entry?.resolvedModelVersions?.[0];
  if (!entry || !resolved || resolved === headline.topModel || !getModelPricing(resolved)) {
    return "";
  }
  const repriced = estimateTokenCostUsd(resolved, {
    promptTokens: headline.topSummary.averagePromptTokensPerInvestigation ?? 0,
    completionTokens: headline.topSummary.averageCompletionTokensPerInvestigation ?? 0,
    thinkingTokens: headline.topSummary.averageThinkingTokensPerInvestigation ?? 0,
    totalTokens: headline.topSummary.averageTotalTokensPerInvestigation ?? 0,
  });
  return (
    ` Note: ${headline.topModel} resolved to ${resolved} in this run; re-pricing its average tokens at the ` +
    `configured ${resolved} rates in lib/gemini/pricing.ts yields ${usd(repriced)}/investigation ` +
    `rather than the reported ${usd(headline.topSummary.estimatedCostPerInvestigationUsd)}.`
  );
}

/** Candid one-paragraph explanation of which model is headlined and why. */
export function getModelSelectionNote(report: EvaluationReport): string {
  const headline = getModelHeadline(report);
  const topRetries = retryInfo(report, headline.topModel);
  const primaryRetries = retryInfo(report, headline.primaryModel);
  if (headline.sameModel) {
    return (
      `Top-accuracy model: ${headline.topModel} — ${pct(headline.topSummary.top1Accuracy)} Top-1, ` +
      `${pct(headline.topSummary.top3Accuracy)} Top-3, ${pct(headline.topSummary.failureRate)} failure rate ` +
      `(${topRetries.retries} rate-limit retries, ${topRetries.waitSeconds}s total wait).`
    );
  }
  return (
    `Top-accuracy model: ${headline.topModel} — ${pct(headline.topSummary.top1Accuracy)} Top-1, ` +
    `${pct(headline.topSummary.top3Accuracy)} Top-3, ${pct(headline.topSummary.evidenceRecallAt5)} evidence recall@5, ` +
    `${pct(headline.topSummary.failureRate)} failure rate (${topRetries.retries} rate-limit retries, ${topRetries.waitSeconds}s total wait). ` +
    `Primary ablation arm (higher/separate free-tier quota target): ${headline.primaryModel} — ` +
    `${pct(headline.primarySummary.top1Accuracy)} Top-1, ${pct(headline.primarySummary.top3Accuracy)} Top-3, ` +
    `${pct(headline.primarySummary.failureRate)} failure rate (${primaryRetries.retries} rate-limit retries, ${primaryRetries.waitSeconds}s total wait). ` +
    `Tradeoff: the flash-lite arm targets a higher/separate free-tier quota as the primary ablation arm, ` +
    `but in this run it scored lower and its estimated cost per investigation was ` +
    `${usd(headline.primarySummary.estimatedCostPerInvestigationUsd)} vs ` +
    `${usd(headline.topSummary.estimatedCostPerInvestigationUsd)} for ${headline.topModel}. ` +
    `Cost figures are estimates from measured token counts at the rates configured in lib/gemini/pricing.ts.` +
    getResolvedBackendNote(headline)
  );
}

export interface AblationCaptions {
  a: string;
  b: string;
  c: string;
  d: string;
}

/** Candid captions for the ablation charts, computed from the committed report values. */
export function getAblationCaptions(report: EvaluationReport): AblationCaptions {
  const { ablations } = report;
  const a = ablations.a_retrieval_vs_no_retrieval;
  const b = ablations.b_history_vs_no_history;
  const c = ablations.c_ranking_score_vs_model_score;
  const d = ablations.d_vector_only_vs_hybrid_retrieval;
  const n = a.withRetrieval.caseCount;

  const aDiff = casesFor(Math.abs(a.withRetrieval.top1Accuracy - a.withoutRetrieval.top1Accuracy), n);
  const aFailWith = casesFor(a.withRetrieval.failureRate, n);
  const aFailWithout = casesFor(a.withoutRetrieval.failureRate, n);
  const aCaption =
    `With retrieval: Top-1 ${pct(a.withRetrieval.top1Accuracy)} vs ${pct(a.withoutRetrieval.top1Accuracy)} without, ` +
    `Top-3 ${pct(a.withRetrieval.top3Accuracy)} vs ${pct(a.withoutRetrieval.top3Accuracy)}, ` +
    `evidence recall@5 ${pct(a.withRetrieval.evidenceRecallAt5)} vs ${pct(a.withoutRetrieval.evidenceRecallAt5)}. ` +
    `Retrieval did not win on Top-1/Top-3 here: the with-retrieval arm had ${aFailWith} of ${n} schema failures ` +
    `vs ${aFailWithout} without, while evidence recall was higher with retrieval. ` +
    `At n=${n}, one incident is ${perCasePp(n)}, so a ${aDiff}-incident Top-1 swing is within noise.`;

  const bDiff = casesFor(Math.abs(b.withHistory.top1Accuracy - b.withoutHistory.top1Accuracy), n);
  const bFailWith = casesFor(b.withHistory.failureRate, n);
  const bFailWithout = casesFor(b.withoutHistory.failureRate, n);
  const bCaption =
    `With history: Top-1 ${pct(b.withHistory.top1Accuracy)} vs ${pct(b.withoutHistory.top1Accuracy)} without, ` +
    `Top-3 ${pct(b.withHistory.top3Accuracy)} vs ${pct(b.withoutHistory.top3Accuracy)}, ` +
    `evidence recall@5 ${pct(b.withHistory.evidenceRecallAt5)} vs ${pct(b.withoutHistory.evidenceRecallAt5)}. ` +
    `Without history scored higher on Top-1/Top-3 here; the with-history arm had ${bFailWith} of ${n} schema failures ` +
    `vs ${bFailWithout} without. At n=${n}, a ${bDiff}-incident Top-1 difference is within noise.`;

  const cDiff = casesFor(Math.abs(c.rankingScoreTop1Accuracy - c.modelScoreTop1Accuracy), n);
  const cCaption =
    `Ranking score Top-1 ${pct(c.rankingScoreTop1Accuracy)} vs raw model score ${pct(c.modelScoreTop1Accuracy)}. ` +
    `The raw model score won Top-1 in this run; the ranking score is a transparent evidence-coverage heuristic, ` +
    `not the model's self-reported confidence, and both include the failed cases. ` +
    `At n=${n}, a ${cDiff}-incident gap is suggestive but small.`;

  const vectorCases = casesFor(d.vectorOnlyTop1RunbookMatchRate, n);
  const hybridCases = casesFor(d.hybridTop1RunbookMatchRate, n);
  const dCaption =
    `Top-1 runbook match rate: vector-only ${pct(d.vectorOnlyTop1RunbookMatchRate)} (${vectorCases}/${n}) vs ` +
    `hybrid ${pct(d.hybridTop1RunbookMatchRate)} (${hybridCases}/${n}), a ${pp(
      d.hybridTop1RunbookMatchRate - d.vectorOnlyTop1RunbookMatchRate,
    )} gain. ` +
    "This is the clearest gain across the ablations; the sample is still small (n=16), but the direction and size align with the retrieval change.";

  return { a: aCaption, b: bCaption, c: cCaption, d: dCaption };
}

/** Context for the primary run's failure rate, drawn from the report and FAILURE_ANALYSIS.md. */
export function getFailureRateContext(report: EvaluationReport): string {
  const n = report.primary.caseCount;
  const failed = casesFor(report.primary.failureRate, n);
  return (
    `${failed} of ${n} cases failed (${pct(report.primary.failureRate)}) in the primary ${report.model} run. ` +
    'FAILURE_ANALYSIS.md attributes these to JSON schema failures ("Invalid input: expected object, received array"); ' +
    `rate-limit retries across Gemini arms: ${describeRetryArms(report)}. ` +
    "Failed cases count as wrong in the accuracy numbers above; see FAILURE_ANALYSIS.md for the non-failed subset."
  );
}

/** Context for the primary run's P95 latency. */
export function getLatencyContext(report: EvaluationReport): string {
  const p95Seconds = (report.primary.latencyP95Ms / 1000).toFixed(1);
  const p50Seconds = (report.primary.latencyP50Ms / 1000).toFixed(1);
  return (
    `P95 latency is ${p95Seconds}s (P50 ${p50Seconds}s). That P95 sits close to the 60s Vercel maxDuration ` +
    `limit exported by the investigate routes. Rate-limit retries across Gemini arms: ${describeRetryArms(report)}. ` +
    `Model latency plus retry overhead can hit the function timeout.`
  );
}

/** Clarifies the demo, evaluation, and 216-incident multi-seed dataset counts. */
export function getDatasetScopeNote(report: EvaluationReport): string {
  return (
    "Counts: 5 demo incidents are seeded for demo mode; " +
    `${report.datasetSize} synthetic incidents are used for evaluation (${report.splitCounts.dev} dev / ` +
    `${report.splitCounts.validation} validation / ${report.splitCounts.test} held-out test). ` +
    "A separate 216-incident multi-seed harness exists as a mock-provider baseline " +
    "(data/evaluation-report-mock-216.json), not live Gemini."
  );
}

export interface ModelComparisonRow {
  id: string;
  label: string;
  model: string;
  kind: EvaluationBenchmarkEntry["kind"];
  top1Accuracy: number;
  top3Accuracy: number;
  evidenceRecallAt5: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  estimatedCostPerInvestigationUsd: number;
  failureRate: number;
  rateLimitRetries: number;
}

/** Verified benchmark rows exactly as committed in the report (no invented figures). */
export function getModelComparisonRows(report: EvaluationReport): ModelComparisonRow[] {
  const entries = report.benchmarks ?? [];
  if (entries.length === 0) {
    return [
      {
        id: report.model,
        label: report.model,
        model: report.model,
        kind: /^gemini/i.test(report.model) ? "llm" : report.model === "mock" ? "mock" : "heuristic",
        top1Accuracy: report.primary.top1Accuracy,
        top3Accuracy: report.primary.top3Accuracy,
        evidenceRecallAt5: report.primary.evidenceRecallAt5,
        latencyP50Ms: report.primary.latencyP50Ms,
        latencyP95Ms: report.primary.latencyP95Ms,
        estimatedCostPerInvestigationUsd: report.primary.estimatedCostPerInvestigationUsd ?? 0,
        failureRate: report.primary.failureRate,
        rateLimitRetries: 0,
      },
    ];
  }
  return entries.map((entry) => ({
    id: entry.id,
    label: entry.kind === "heuristic" ? "Heuristic" : entry.model,
    model: entry.model,
    kind: entry.kind,
    top1Accuracy: entry.summary.top1Accuracy,
    top3Accuracy: entry.summary.top3Accuracy,
    evidenceRecallAt5: entry.summary.evidenceRecallAt5,
    latencyP50Ms: entry.summary.latencyP50Ms,
    latencyP95Ms: entry.summary.latencyP95Ms,
    estimatedCostPerInvestigationUsd: entry.summary.estimatedCostPerInvestigationUsd ?? 0,
    failureRate: entry.summary.failureRate,
    rateLimitRetries: entry.rateLimitRetries ?? 0,
  }));
}

/** One-line plain-English takeaway derived from the displayed primary KPI cards. */
export function getEvaluationTakeaway(report: EvaluationReport): string {
  const summary = report.primary;
  return (
    `Top-3 is ${pct(summary.top3Accuracy)}, so the right cause is usually in the shortlist; ` +
    `Top-1 is ${pct(summary.top1Accuracy)} and failure rate is ${pct(summary.failureRate)} on the ${report.model} primary run.`
  );
}

export interface ModelTradeoffSummary {
  rows: ModelComparisonRow[];
  flash: ModelComparisonRow | null;
  flashLite: ModelComparisonRow | null;
  heuristic: ModelComparisonRow | null;
  note: string;
}

function describeTradeoffRow(label: string, row: ModelComparisonRow | null): string {
  if (!row) return `${label}: not present in this report`;
  return (
    `${label} (${row.model}): Top-1 ${pct(row.top1Accuracy)}, P50 ${Math.round(row.latencyP50Ms)}ms, ` +
    `${usd(row.estimatedCostPerInvestigationUsd)}/investigation, ${pct(row.failureRate)} failure rate`
  );
}

/**
 * Accuracy vs. latency vs. cost comparison for the flash, flash-lite, and
 * heuristic rows present in the report. Uses only committed report figures.
 */
export function getModelTradeoff(report: EvaluationReport): ModelTradeoffSummary {
  const rows = getModelComparisonRows(report);
  const llms = rows.filter((row) => row.kind === "llm");
  const heuristic = rows.find((row) => row.kind === "heuristic") ?? null;
  const flash =
    llms.find((row) => /2\.5-flash/.test(row.model) && !/lite/i.test(row.model)) ??
    llms.find((row) => /flash/i.test(row.model) && !/lite/i.test(row.model)) ??
    null;
  const flashLite =
    llms.find((row) => row.id !== flash?.id && /flash-lite/i.test(row.model)) ??
    llms.find((row) => row.id !== flash?.id) ??
    null;
  const note =
    `Model tradeoff from the committed report — ${describeTradeoffRow("Flash", flash)}; ` +
    `${describeTradeoffRow("Flash-lite", flashLite)}; ${describeTradeoffRow("Heuristic", heuristic)}. ` +
    "Cost figures are estimates from measured token counts at the rates configured in lib/gemini/pricing.ts."
  return { rows, flash, flashLite, heuristic, note };
}
