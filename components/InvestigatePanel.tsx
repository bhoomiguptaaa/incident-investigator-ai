"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AnalysisRun, Evidence, Prediction, Recommendation } from "@/lib/types";
import type { EvidenceCatalogItem } from "@/lib/gemini/types";
import type {
  StreamCitation,
  StreamHypothesis,
  InvestigationStreamEvent,
} from "@/lib/investigation/stream-events";
import { RootCauseView, type ExpandedEvidenceState } from "@/components/RootCauseView";
import { ProviderBadge } from "@/components/ProviderBadge";
import { useIncidentEvidence } from "@/components/IncidentEvidenceContext";

interface InvestigateResponse {
  analysisRun: AnalysisRun;
  predictions: Prediction[];
  evidence: Evidence[];
  recommendations: Recommendation[];
  evidenceCatalog: EvidenceCatalogItem[];
  finalRootCause: string;
  fallbackReason?: string;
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

export const INVESTIGATION_CLIENT_TIMEOUT_MS = 45_000;

interface InvestigatePanelProps {
  incidentId: string;
  hasPreviousRun?: boolean;
  groundTruth?: string | null;
  streamTimeoutMs?: number;
  onExpandedEvidenceChange?: (state: ExpandedEvidenceState) => void;
}

const PROGRESS_STEPS = ["Retrieving runbooks", "Ranking causes", "Verifying evidence"] as const;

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

function activeProgressStep(stages: StageEntry[]): number {
  if (stages.some((stage) => stage.type === "hypotheses")) return 2;
  if (stages.some((stage) => stage.type === "context")) return 1;
  return 0;
}

function Spinner() {
  return (
    <svg
      aria-hidden="true"
      className="h-4 w-4 animate-spin"
      viewBox="0 0 24 24"
      fill="none"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path
        className="opacity-90"
        fill="currentColor"
        d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z"
      />
    </svg>
  );
}

function isClientTimeoutError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.name === "TimeoutError" || error.name === "AbortError" || /timed?[ _]?out|ETIMEDOUT|abort/i.test(error.message);
  }
  return typeof error === "object" && error !== null && "name" in error && (error.name === "TimeoutError" || error.name === "AbortError");
}

export function InvestigatePanel({
  incidentId,
  hasPreviousRun = false,
  groundTruth = null,
  streamTimeoutMs = INVESTIGATION_CLIENT_TIMEOUT_MS,
  onExpandedEvidenceChange,
}: InvestigatePanelProps) {
  const sharedEvidence = useIncidentEvidence();
  const setSharedEvidence = sharedEvidence?.setExpanded;
  const handleExpandedEvidenceChange = useCallback(
    (state: ExpandedEvidenceState) => {
      setSharedEvidence?.(state);
      onExpandedEvidenceChange?.(state);
    },
    [setSharedEvidence, onExpandedEvidenceChange],
  );
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<InvestigateResponse | null>(null);
  const [stages, setStages] = useState<StageEntry[]>([]);
  const [failedStep, setFailedStep] = useState<number | null>(null);
  const [partialHypotheses, setPartialHypotheses] = useState<PartialHypotheses | null>(null);
  const activeControllerRef = useRef<AbortController | null>(null);
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
    };
  }, []);

  function showHttpError(httpStatus: number): void {
    if (httpStatus === 429) {
      setError("Rate limit exceeded — too many investigations requested in a short window. Wait a moment and try again.");
    } else if (httpStatus === 502) {
      setError(
        "The AI provider failed to complete the investigation. Check the server configuration and try again in a moment.",
      );
    } else {
      setError(
        `The investigation request failed (HTTP ${httpStatus}). Check your connection and server configuration, then try again.`,
      );
    }
    setStatus("error");
    setFailedStep(activeProgressStep(stages));
  }

  async function runJsonFallback(): Promise<boolean> {
    const response = await fetch(`/api/incidents/${incidentId}/investigate`, { method: "POST" });
    const body = await response.json();

    if (!response.ok) {
      showHttpError(response.status);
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
    setFailedStep(null);
    setPartialHypotheses(null);

    const latestStages: StageEntry[] = [];
    const controller = new AbortController();
    activeControllerRef.current = controller;
    let timedOut = false;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
        void reader?.cancel().catch(() => {});
        reject(new DOMException(`Investigation request timed out after ${streamTimeoutMs}ms`, "TimeoutError"));
      }, streamTimeoutMs);
    });
    timeoutPromise.catch(() => {});

    try {
      const response = await Promise.race([
        fetch(`/api/incidents/${incidentId}/investigate/stream`, {
          method: "POST",
          signal: controller.signal,
        }),
        timeoutPromise,
      ]);
      if (!response.ok) {
        showHttpError(response.status);
        return;
      }
      if (!response.body) {
        // Non-streaming fallback only when the endpoint does not expose a stream body
        // (e.g., plain JSON proxies/test stubs), never after a timeout or stream failure.
        await runJsonFallback();
        return;
      }

      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let sawFinal = false;
      let sawError = false;

      const processLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const event = JSON.parse(trimmed) as InvestigationStreamEvent;
        if (event.type === "keepalive") {
          return;
        }
        if (event.type === "final") {
          sawFinal = true;
          setResult(event.report);
          return;
        }
        if (event.type === "error") {
          sawError = true;
          setError(event.error);
          setFailedStep(activeProgressStep(latestStages));
          setStatus("error");
          return;
        }
        const stage = stageEntryFromEvent(event);
        if (stage) {
          latestStages.push(stage);
          setStages([...latestStages]);
        }
        if (event.type === "hypotheses") {
          setPartialHypotheses({ hypotheses: event.hypotheses, citations: event.citations });
        }
      };

      while (true) {
        const { value, done } = await Promise.race([reader.read(), timeoutPromise]);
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
    } catch (err) {
      if (unmountedRef.current) return;
      setError(
        timedOut || isClientTimeoutError(err)
          ? "The investigation timed out before completing. Please try again in a moment."
          : "Network error while contacting the investigation pipeline. Check your connection and try again.",
      );
      setFailedStep(activeProgressStep(latestStages));
      setStatus("error");
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
      }
    }
  }

  const revealInvestigate = status === "done" || hasPreviousRun;
  const stepIndex = status === "done" ? PROGRESS_STEPS.length : activeProgressStep(stages);
  const activeFailedStep = status === "error" ? failedStep : null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <button
          id="investigate-button"
          type="button"
          onClick={runInvestigation}
          disabled={status === "loading"}
          className="inline-flex items-center gap-2 rounded-md bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400"
        >
          {status === "loading" ? <Spinner /> : null}
          {status === "loading" ? "Investigating..." : revealInvestigate ? "Re-investigate" : "Investigate"}
        </button>
        {result ? (
          <span className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <ProviderBadge model={result.analysisRun.model} />
            {result.fallbackReason ? (
              <span className="rounded-full border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                {result.fallbackReason}
              </span>
            ) : null}
            <span>
              {result.analysisRun.model} · promptVersion {result.analysisRun.promptVersion} · {result.analysisRun.latencyMs}ms
            </span>
          </span>
        ) : null}
      </div>

      {status === "error" && error ? (
        <div className="rounded-md border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      ) : null}

      {status === "loading" || status === "error" || stages.length > 0 ? (
        <div className="rounded-lg border border-slate-800 bg-slate-900/30 px-4 py-4 text-sm">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">Investigation progress</div>
          {status === "loading" || stages.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
              {status === "loading" ? (
                <span className="text-sky-300">
                  <Spinner />
                </span>
              ) : null}
              {PROGRESS_STEPS.map((step, index) => {
                const failed = activeFailedStep === index;
                return (
                  <span key={step} className="flex items-center gap-1.5">
                    {index > 0 ? (
                      <span aria-hidden className={failed ? "text-red-400" : "text-slate-600"}>
                        →
                      </span>
                    ) : null}
                    <span
                      data-failed={failed ? "true" : undefined}
                      className={
                        failed
                          ? "flex items-center gap-1 font-semibold text-red-300"
                          : index < stepIndex
                            ? "text-emerald-300"
                            : index === stepIndex
                              ? "font-semibold text-sky-300"
                              : "text-slate-500"
                      }
                    >
                      {failed ? <span aria-hidden>✕</span> : null}
                      {step}
                    </span>
                  </span>
                );
              })}
            </div>
          ) : null}
          {stages.length === 0 && status === "loading" ? (
            <p className="mt-2 text-slate-400">Starting investigation...</p>
          ) : stages.length === 0 && status === "error" ? (
            <p className="mt-2 text-red-300">Failed before the first stage completed.</p>
          ) : (
            <ol className="mt-2 flex flex-col gap-2">
              {stages.map((stage, index) => {
                const isLast = index === stages.length - 1;
                const failed = activeFailedStep !== null && isLast && activeFailedStep === index;
                return (
                  <li key={`${stage.type}-${index}`} className="flex items-start gap-2">
                    <span className={`mt-0.5 ${failed ? "text-red-400" : "text-emerald-400"}`}>
                      {failed ? "✕" : "✓"}
                    </span>
                    <div>
                      <div className={`font-medium ${failed ? "text-red-200" : "text-slate-200"}`}>{stage.label}</div>
                      <div className="text-xs text-slate-500">{stage.detail}</div>
                    </div>
                  </li>
                );
              })}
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

          <RootCauseView
            predictions={result.predictions}
            recommendations={result.recommendations}
            evidence={result.evidence}
            evidenceCatalog={result.evidenceCatalog}
            groundTruth={groundTruth}
            onExpandedEvidenceChange={handleExpandedEvidenceChange}
          />
        </div>
      ) : null}
    </div>
  );
}
