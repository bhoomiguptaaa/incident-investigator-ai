"use client";

import { useState } from "react";
import type { AnalysisRun, Evidence, Prediction, Recommendation } from "@/lib/types";
import type { EvidenceCatalogItem } from "@/lib/gemini/types";
import type {
  StreamCitation,
  StreamHypothesis,
  InvestigationStreamEvent,
} from "@/lib/investigation/stream-events";

interface InvestigateResponse {
  analysisRun: AnalysisRun;
  predictions: Prediction[];
  evidence: Evidence[];
  recommendations: Recommendation[];
  evidenceCatalog: EvidenceCatalogItem[];
  finalRootCause: string;
}

interface StageEntry {
  type: string;
  label: string;
  detail: string;
}

interface PartialHypotheses {
  hypotheses: StreamHypothesis[];
  citations: StreamCitation[];
}

function catalogKey(sourceType: string, sourceId: string): string {
  return `${sourceType}:${sourceId}`;
}

function EvidenceList({
  evidence,
  catalogByKey,
  supportType,
}: {
  evidence: Evidence[];
  catalogByKey: Map<string, EvidenceCatalogItem>;
  supportType: "supporting" | "contradicting";
}) {
  const filtered = evidence.filter((item) => item.supportType === supportType);
  if (filtered.length === 0) {
    return <p className="text-xs text-slate-500">None cited.</p>;
  }

  return (
    <ul className="flex flex-col gap-1.5">
      {filtered.map((item) => {
        const catalogItem = catalogByKey.get(catalogKey(item.sourceType, item.sourceId));
        return (
          <li key={item.id} className="rounded border border-slate-800/70 bg-slate-950/40 px-2.5 py-1.5 text-xs">
            <span className="mr-1.5 font-mono text-slate-500">{catalogItem?.id ?? item.sourceId}</span>
            <span className="text-slate-300">{catalogItem?.summary ?? "(evidence detail unavailable)"}</span>
            {typeof catalogItem?.similarity === "number" ? (
              <span className="ml-1.5 text-slate-600">({(catalogItem.similarity * 100).toFixed(0)}% match)</span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function stageEntryFromEvent(event: InvestigationStreamEvent): StageEntry | null {
  if (event.type === "telemetry") {
    return {
      type: "telemetry",
      label: "Telemetry summary & anomaly filtering",
      detail: `${event.logEventCount} log events · ${event.metricEventCount} metric points · ${event.anomalyCount} anomalous windows`,
    };
  }
  if (event.type === "context") {
    const topService = event.rootCauseServices[0]?.service;
    return {
      type: "context",
      label: "Retrieval & topology context",
      detail: `${event.retrievedDocuments} runbooks · ${event.similarIncidents} similar incidents · ${event.evidenceCatalogSize} evidence items${topService ? ` · top service ${topService}` : ""}`,
    };
  }
  if (event.type === "hypotheses") {
    return {
      type: "hypotheses",
      label: "Ranked root-cause hypotheses & evidence citations",
      detail: `${event.hypotheses.length} hypotheses · ${event.citations.length} citations`,
    };
  }
  return null;
}

export function InvestigatePanel({ incidentId }: { incidentId: string }) {
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<InvestigateResponse | null>(null);
  const [stages, setStages] = useState<StageEntry[]>([]);
  const [partialHypotheses, setPartialHypotheses] = useState<PartialHypotheses | null>(null);

  function showHttpError(httpStatus: number, body: { error?: string }): void {
    if (httpStatus === 429) {
      setError("Rate limit exceeded — too many investigations requested in a short window. Wait a moment and try again.");
    } else if (httpStatus === 502) {
      setError(`Investigation pipeline failed: ${body.error ?? "unknown error from the model provider."}`);
    } else {
      setError(body.error ?? `Investigation request failed (HTTP ${httpStatus}).`);
    }
    setStatus("error");
  }

  async function runJsonFallback(): Promise<boolean> {
    const response = await fetch(`/api/incidents/${incidentId}/investigate`, { method: "POST" });
    const body = await response.json();

    if (!response.ok) {
      showHttpError(response.status, body);
      return false;
    }

    setResult(body as InvestigateResponse);
    setStatus("done");
    return true;
  }

  async function runInvestigation() {
    setStatus("loading");
    setError(null);
    setResult(null);
    setStages([]);
    setPartialHypotheses(null);

    try {
      const response = await fetch(`/api/incidents/${incidentId}/investigate/stream`, { method: "POST" });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        showHttpError(response.status, body);
        return;
      }
      if (!response.body) {
        throw new Error("Streaming response has no body");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let sawFinal = false;
      let sawError = false;

      const processLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const event = JSON.parse(trimmed) as InvestigationStreamEvent;
        if (event.type === "final") {
          sawFinal = true;
          setResult(event.report);
          return;
        }
        if (event.type === "error") {
          sawError = true;
          setError(event.error);
          setStatus("error");
          return;
        }
        const stage = stageEntryFromEvent(event);
        if (stage) {
          setStages((previous) => [...previous, stage]);
        }
        if (event.type === "hypotheses") {
          setPartialHypotheses({ hypotheses: event.hypotheses, citations: event.citations });
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIndex = buffer.indexOf("\n");
        while (newlineIndex >= 0) {
          processLine(buffer.slice(0, newlineIndex));
          buffer = buffer.slice(newlineIndex + 1);
          newlineIndex = buffer.indexOf("\n");
        }
      }
      buffer += decoder.decode();
      if (buffer.trim().length > 0) processLine(buffer);

      if (sawFinal) {
        setStatus("done");
        return;
      }
      if (sawError) return;
      throw new Error("Stream ended before the final report");
    } catch {
      // Graceful fallback: if streaming failed before an explicit error event,
      // retry with the existing non-streaming JSON endpoint.
      try {
        await runJsonFallback();
      } catch {
        setError("Network error while contacting the investigation pipeline. Check your connection and try again.");
        setStatus("error");
      }
    }
  }

  const catalogByKey = new Map<string, EvidenceCatalogItem>();
  if (result) {
    for (const item of result.evidenceCatalog) {
      catalogByKey.set(catalogKey(item.sourceType, item.sourceId), item);
    }
  }

  const evidenceByPrediction = new Map<string, Evidence[]>();
  if (result) {
    for (const item of result.evidence) {
      const list = evidenceByPrediction.get(item.predictionId) ?? [];
      list.push(item);
      evidenceByPrediction.set(item.predictionId, list);
    }
  }

  const sortedPredictions = result ? [...result.predictions].sort((a, b) => a.rank - b.rank) : [];
  const sortedRecommendations = result
    ? [...result.recommendations].sort((a, b) => a.priority - b.priority)
    : [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={runInvestigation}
          disabled={status === "loading"}
          className="rounded-md bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400"
        >
          {status === "loading" ? "Investigating..." : status === "done" ? "Re-run investigation" : "Investigate"}
        </button>
        {result ? (
          <span className="flex items-center gap-2 text-xs text-slate-500">
            {result.analysisRun.model} · promptVersion {result.analysisRun.promptVersion} · {result.analysisRun.latencyMs}ms
            {result.analysisRun.model.toLowerCase().includes("mock") ? (
              <span
                title="Deterministic mock model, not live Gemini output."
                className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-300"
              >
                Mock model
              </span>
            ) : null}
          </span>
        ) : null}
      </div>

      {status === "error" && error ? (
        <div className="rounded-md border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      ) : null}

      {status === "loading" || stages.length > 0 ? (
        <div className="rounded-lg border border-slate-800 bg-slate-900/30 px-4 py-4 text-sm">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">Investigation progress</div>
          {stages.length === 0 && status === "loading" ? (
            <p className="mt-2 text-slate-400">Starting investigation...</p>
          ) : (
            <ol className="mt-2 flex flex-col gap-2">
              {stages.map((stage, index) => (
                <li key={`${stage.type}-${index}`} className="flex items-start gap-2">
                  <span className="mt-0.5 text-emerald-400">✓</span>
                  <div>
                    <div className="font-medium text-slate-200">{stage.label}</div>
                    <div className="text-xs text-slate-500">{stage.detail}</div>
                  </div>
                </li>
              ))}
            </ol>
          )}
          {status === "loading" && stages.length > 0 ? (
            <p className="mt-2 text-xs text-slate-500">Working on the next stage...</p>
          ) : null}
        </div>
      ) : null}

      {partialHypotheses && !result && status === "loading" ? (
        <div className="rounded-lg border border-slate-800 bg-slate-900/30 p-4">
          <h3 className="mb-2 text-sm font-semibold text-slate-200">Ranked candidates so far</h3>
          <ol className="flex flex-col gap-2">
            {partialHypotheses.hypotheses.map((hypothesis) => (
              <li key={hypothesis.rootCause} className="text-sm text-slate-300">
                <span className="mr-2 font-mono text-xs text-slate-500">#{hypothesis.rank}</span>
                {hypothesis.rootCause}
                <span className="ml-2 text-xs text-slate-500">score {hypothesis.confidence.toFixed(2)}</span>
              </li>
            ))}
          </ol>
          {partialHypotheses.citations.length > 0 ? (
            <ul className="mt-3 flex flex-col gap-1">
              {partialHypotheses.citations.slice(0, 5).map((citation, index) => (
                <li key={`${citation.rootCause}-${citation.sourceId}-${index}`} className="text-xs text-slate-400">
                  {citation.rootCause}: {citation.summary}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {result ? (
        <div className="flex flex-col gap-6">
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4">
            <div className="text-xs font-semibold uppercase tracking-wide text-emerald-400">Final root cause</div>
            <div className="mt-1 text-lg font-semibold text-emerald-100">{result.finalRootCause}</div>
          </div>

          <div>
            <h3 className="mb-3 text-sm font-semibold text-slate-200">Ranked candidates</h3>
            <div className="flex flex-col gap-4">
              {sortedPredictions.map((prediction) => {
                const predictionEvidence = evidenceByPrediction.get(prediction.id) ?? [];
                return (
                  <div
                    key={prediction.id}
                    className={`rounded-lg border p-4 ${
                      prediction.rank === 1 ? "border-emerald-500/40 bg-emerald-500/5" : "border-slate-800 bg-slate-900/30"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-800 text-xs font-bold text-slate-200">
                          {prediction.rank}
                        </span>
                        <span className="font-medium text-slate-100">{prediction.rootCause}</span>
                      </div>
                      <span
                        title="Evidence coverage + retrieval similarity + historical match + verifier agreement, minus contradiction penalty. Not a calibrated probability."
                        className="cursor-help rounded-full border border-slate-700 bg-slate-800/60 px-2.5 py-0.5 text-xs font-medium text-slate-300"
                      >
                        Ranking score: {prediction.confidence.toFixed(2)}
                      </span>
                    </div>

                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <div>
                        <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-emerald-400">
                          Supporting evidence
                        </div>
                        <EvidenceList evidence={predictionEvidence} catalogByKey={catalogByKey} supportType="supporting" />
                      </div>
                      <div>
                        <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-red-400">
                          Contradicting evidence
                        </div>
                        <EvidenceList evidence={predictionEvidence} catalogByKey={catalogByKey} supportType="contradicting" />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {sortedRecommendations.length > 0 ? (
            <div>
              <h3 className="mb-3 text-sm font-semibold text-slate-200">Recommended actions</h3>
              <ol className="flex flex-col gap-2">
                {sortedRecommendations.map((recommendation) => (
                  <li
                    key={recommendation.id}
                    className="flex items-start gap-3 rounded-md border border-slate-800 bg-slate-900/30 px-3 py-2 text-sm"
                  >
                    <span className="mt-0.5 shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-xs font-semibold text-sky-300">
                      P{recommendation.priority}
                    </span>
                    <span className="text-slate-200">{recommendation.action}</span>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
