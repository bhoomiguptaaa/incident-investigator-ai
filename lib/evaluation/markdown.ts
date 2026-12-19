import type { EvaluationBenchmarkEntry, EvaluationReport } from "@/lib/evaluation/report";

function pct(value: number | undefined): string {
  return `${((value ?? 0) * 100).toFixed(1)}%`;
}

function ms(value: number): string {
  return `${value.toFixed(0)}ms`;
}

function usd(value: number | undefined): string {
  const n = value ?? 0;
  if (n === 0) return "$0.0000";
  return `$${n.toFixed(5)}`;
}

function tokens(value: number | undefined): string {
  return Math.round(value ?? 0).toLocaleString("en-US");
}

function interval(ci: { mean: number; halfWidth: number; n: number }): string {
  return `${pct(ci.mean)} ± ${((ci.halfWidth ?? 0) * 100).toFixed(1)}% (n=${ci.n})`;
}

function buildBenchmarkRows(report: EvaluationReport): EvaluationBenchmarkEntry[] {
  if (report.benchmarks && report.benchmarks.length > 0) {
    return report.benchmarks;
  }
  const rows: EvaluationBenchmarkEntry[] = [];
  if (report.heuristicBaseline) {
    rows.push({
      id: "heuristic-baseline",
      label: "Heuristic Baseline (per-service error/anomaly count)",
      kind: "heuristic",
      model: "heuristic-baseline",
      embeddingModel: null,
      summary: report.heuristicBaseline,
      rateLimitRetries: 0,
      totalRetryWaitMs: 0,
    });
  }
  rows.push({
    id: report.model,
    label: report.model,
    kind: report.model === "mock" ? "mock" : "llm",
    model: report.model,
    embeddingModel: report.embeddingModel,
    summary: report.primary,
  });
  return rows;
}

export function formatEvaluationMarkdown(report: EvaluationReport): string {
  const lines: string[] = [];
  const rows = buildBenchmarkRows(report);

  lines.push("# Incident Investigator Evaluation Benchmark");
  lines.push("");
  lines.push(`- **Generated at:** ${report.generatedAt}`);
  lines.push(`- **Dataset:** ${report.datasetSize} ${report.dataset ?? "synthetic"} incidents (${report.splitCounts.dev} dev / ${report.splitCounts.validation} validation / ${report.splitCounts.test} held-out test)`);
  lines.push(`- **Primary LLM model:** \`${report.model}\``);
  lines.push(`- **Embedding model:** \`${report.embeddingModel}\``);
  lines.push("");

  lines.push("## Benchmark Comparison (Held-Out Test Split)");
  lines.push("");
  lines.push(
    "| Evaluator / Model | Type | Top-1 Acc. | Top-3 Acc. | Tie Rate | Evidence Recall | Cited Evidence Recall | Unsupported Rate | P50 Latency | P95 Latency | Avg Req/Inv | Avg Tokens/Inv | Est. Cost/Inv | Total Est. Cost | Failure Rate | 429/5xx Retries |",
  );
  lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");

  for (const row of rows) {
    const s = row.summary;
    const resolvedSuffix =
      row.resolvedModelVersions &&
      row.resolvedModelVersions.length > 0 &&
      row.resolvedModelVersions.some((v) => v !== row.model)
        ? ` (backend: ${row.resolvedModelVersions.join(", ")})`
        : "";
    lines.push(
      `| ${row.label}${resolvedSuffix} | ${row.kind} | ${pct(s.top1Accuracy)} | ${pct(s.top3Accuracy)} | ${pct(s.top1TieRate)} | ${pct(s.evidenceRecallAt5)} | ${pct(s.citedEvidenceRecall)} | ${pct(s.unsupportedEvidenceRate)} | ${ms(s.latencyP50Ms)} | ${ms(s.latencyP95Ms)} | ${s.averageRequestsPerInvestigation.toFixed(1)} | ${tokens(s.averageTotalTokensPerInvestigation)} | ${usd(s.estimatedCostPerInvestigationUsd)} | ${usd(s.totalEstimatedCostUsd)} | ${pct(s.failureRate)} | ${row.rateLimitRetries ?? 0} |`,
    );
  }
  lines.push("");

  const ciRows = rows.filter((row) => row.multiSeed);
  if (ciRows.length > 0 || report.multiSeed) {
    lines.push("## Multi-Seed Aggregation (Mean ± 95% Confidence Interval)");
    lines.push("");
    lines.push(
      "| Evaluator / Model | Seeds | Top-1 Acc. | Top-3 Acc. | Evidence Recall | Cited Evidence Recall |",
    );
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
    for (const row of rows) {
      const ms = row.multiSeed;
      if (!ms) continue;
      lines.push(
        `| ${row.label} | ${ms.seedCount} | ${interval(ms.metrics.top1Accuracy)} | ${interval(ms.metrics.top3Accuracy)} | ${interval(ms.metrics.evidenceRecallAt5)} | ${interval(ms.metrics.citedEvidenceRecall)} |`,
      );
    }
    if (report.multiSeed && !rows.some((row) => row.multiSeed)) {
      lines.push(
        `| ${report.model} | ${report.multiSeed.seedCount} | ${interval(report.multiSeed.metrics.top1Accuracy)} | ${interval(report.multiSeed.metrics.top3Accuracy)} | ${interval(report.multiSeed.metrics.evidenceRecallAt5)} | ${interval(report.multiSeed.metrics.citedEvidenceRecall)} |`,
      );
    }
    lines.push("");
  }

  lines.push("## Token Usage & Cost Breakdown per Investigation");
  lines.push("");
  lines.push("| Model | Resolved Backend Version | Avg Prompt Tokens | Avg Output Tokens | Avg Thinking Tokens | Avg Total Tokens | Est. Cost / Investigation | Pricing Basis |");
  lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |");
  for (const row of rows) {
    const s = row.summary;
    const resolved = row.resolvedModelVersions?.join(", ") || "—";
    lines.push(
      `| \`${row.model}\` | ${resolved} | ${tokens(s.averagePromptTokensPerInvestigation)} | ${tokens(s.averageCompletionTokensPerInvestigation)} | ${tokens(s.averageThinkingTokensPerInvestigation)} | ${tokens(s.averageTotalTokensPerInvestigation)} | ${usd(s.estimatedCostPerInvestigationUsd)} | ${row.pricingNote ?? "—"} |`,
    );
  }
  lines.push("");

  lines.push(`## Ablation Experiments (Primary Model: \`${report.model}\`)`);
  lines.push("");
  lines.push("| Ablation | Arm | Top-1 Acc. | Top-3 Acc. | Evidence Recall | Unsupported Rate | P50 Latency | P95 Latency |");
  lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |");

  const a = report.ablations.a_retrieval_vs_no_retrieval;
  lines.push(
    `| A. Runbook Retrieval | With retrieval | ${pct(a.withRetrieval.top1Accuracy)} | ${pct(a.withRetrieval.top3Accuracy)} | ${pct(a.withRetrieval.evidenceRecallAt5)} | ${pct(a.withRetrieval.unsupportedEvidenceRate)} | ${ms(a.withRetrieval.latencyP50Ms)} | ${ms(a.withRetrieval.latencyP95Ms)} |`,
  );
  lines.push(
    `| A. Runbook Retrieval | Without retrieval | ${pct(a.withoutRetrieval.top1Accuracy)} | ${pct(a.withoutRetrieval.top3Accuracy)} | ${pct(a.withoutRetrieval.evidenceRecallAt5)} | ${pct(a.withoutRetrieval.unsupportedEvidenceRate)} | ${ms(a.withoutRetrieval.latencyP50Ms)} | ${ms(a.withoutRetrieval.latencyP95Ms)} |`,
  );

  const b = report.ablations.b_history_vs_no_history;
  lines.push(
    `| B. Historical Incidents | With history | ${pct(b.withHistory.top1Accuracy)} | ${pct(b.withHistory.top3Accuracy)} | ${pct(b.withHistory.evidenceRecallAt5)} | ${pct(b.withHistory.unsupportedEvidenceRate)} | ${ms(b.withHistory.latencyP50Ms)} | ${ms(b.withHistory.latencyP95Ms)} |`,
  );
  lines.push(
    `| B. Historical Incidents | Without history | ${pct(b.withoutHistory.top1Accuracy)} | ${pct(b.withoutHistory.top3Accuracy)} | ${pct(b.withoutHistory.evidenceRecallAt5)} | ${pct(b.withoutHistory.unsupportedEvidenceRate)} | ${ms(b.withoutHistory.latencyP50Ms)} | ${ms(b.withoutHistory.latencyP95Ms)} |`,
  );
  lines.push("");

  lines.push("### Scoring & Retrieval Ablations (C & D)");
  lines.push("");
  lines.push(
    `- **C. Ranking score vs. raw model score (Top-1 accuracy):** Ranking score ${pct(report.ablations.c_ranking_score_vs_model_score.rankingScoreTop1Accuracy)} vs. raw model score ${pct(report.ablations.c_ranking_score_vs_model_score.modelScoreTop1Accuracy)}`,
  );
  lines.push(
    `- **D. Vector-only vs. hybrid retrieval (Top-1 runbook match rate):** Vector-only ${pct(report.ablations.d_vector_only_vs_hybrid_retrieval.vectorOnlyTop1RunbookMatchRate)} vs. hybrid ${pct(report.ablations.d_vector_only_vs_hybrid_retrieval.hybridTop1RunbookMatchRate)}`,
  );
  const topologyAblation = report.ablations.e_topology_ranking_on_vs_off;
  if (topologyAblation) {
    lines.push("");
    lines.push("| Ablation | Arm | Top-1 Acc. | Top-3 Acc. | Evidence Recall | Cited Evidence Recall | Failure Rate |");
    lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: |");
    const withT = topologyAblation.withTopology;
    const withoutT = topologyAblation.withoutTopology;
    lines.push(
      `| E. Topology ranking weight | topologySupport on | ${pct(withT.top1Accuracy)} | ${pct(withT.top3Accuracy)} | ${pct(withT.evidenceRecallAt5)} | ${pct(withT.citedEvidenceRecall)} | ${pct(withT.failureRate)} |`,
    );
    lines.push(
      `| E. Topology ranking weight | topologySupport off | ${pct(withoutT.top1Accuracy)} | ${pct(withoutT.top3Accuracy)} | ${pct(withoutT.evidenceRecallAt5)} | ${pct(withoutT.citedEvidenceRecall)} | ${pct(withoutT.failureRate)} |`,
    );
  }
  lines.push("");

  const casesWithDetails = rows.filter((r) => r.caseResults && r.caseResults.length > 0);
  if (casesWithDetails.length > 0) {
    const firstCases = casesWithDetails[0]!.caseResults!;
    lines.push("## Per-Incident Test Split Breakdown");
    lines.push("");
    lines.push(
      `| Incident | Ground Truth | ${casesWithDetails.map((r) => `\`${r.model}\` Top-1`).join(" | ")} |`,
    );
    lines.push(`| --- | --- | ${casesWithDetails.map(() => "---").join(" | ")} |`);
    for (let i = 0; i < firstCases.length; i += 1) {
      const ref = firstCases[i]!;
      const cells = casesWithDetails.map((entry) => {
        const c = entry.caseResults?.[i];
        if (!c) return "—";
        if (c.failed) return "FAILED";
        const mark = c.top1Correct ? "PASS" : c.top3Correct ? "TOP-3" : "MISS";
        return `${mark}: \`${c.predictedTop1 ?? "none"}\` (${ms(c.latencyMs)})`;
      });
      lines.push(`| \`${ref.incidentId}\` | \`${ref.faultTruth}\` | ${cells.join(" | ")} |`);
    }
    lines.push("");
  }

  if (report.notes.length > 0) {
    lines.push("## Methodology & Notes");
    lines.push("");
    for (const note of report.notes) {
      lines.push(`- ${note}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
