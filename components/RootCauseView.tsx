"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type {
  Evidence,
  EvidenceSourceType,
  Prediction,
  Recommendation,
} from "@/lib/types";
import type { EvidenceCatalogItem } from "@/lib/gemini/types";
import {
  evaluateVerdict,
  isGroundTruthMatch,
  isNearTie,
} from "@/lib/investigation/rca-view";
import type { TimelineEvidenceHighlight } from "@/lib/investigation/timeline-explorer";

export type ExpandedEvidenceState = TimelineEvidenceHighlight;

interface RootCauseViewProps {
  predictions: Prediction[];
  recommendations: Recommendation[];
  evidence: Evidence[];
  evidenceCatalog: EvidenceCatalogItem[];
  groundTruth?: string | null;
  emptyEvidenceMessage?: string;
  onExpandedEvidenceChange?: (state: ExpandedEvidenceState) => void;
}

const PRIORITY_STYLES: Record<number, string> = {
  1: "border-red-500/50 bg-red-500/15 text-red-200",
  2: "border-amber-500/50 bg-amber-500/15 text-amber-200",
  3: "border-blue-500/50 bg-blue-500/15 text-blue-200",
};

export function PriorityChip({ priority }: { priority: number }) {
  const style = PRIORITY_STYLES[priority] ?? "border-slate-600 bg-slate-800 text-slate-200";
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-xs font-bold ${style}`}
    >
      P{priority}
    </span>
  );
}

const EVIDENCE_GROUPS: Array<{ sourceType: EvidenceSourceType; label: string }> = [
  { sourceType: "log_event", label: "Log lines" },
  { sourceType: "metric_event", label: "Metric anomalies" },
  { sourceType: "document", label: "Runbook citations" },
  { sourceType: "incident", label: "Similar incidents" },
];

function catalogKey(sourceType: string, sourceId: string): string {
  return `${sourceType}:${sourceId}`;
}

function EvidenceGroup({
  label,
  items,
  catalogByKey,
}: {
  label: string;
  items: Evidence[];
  catalogByKey: Map<string, EvidenceCatalogItem>;
}) {
  return (
    <div>
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        {label}
      </div>
      {items.length === 0 ? (
        <p className="text-xs text-slate-500">None cited.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item) => {
            const catalogItem = catalogByKey.get(catalogKey(item.sourceType, item.sourceId));
            const supporting = item.supportType === "supporting";
            return (
              <li
                key={item.id}
                className="flex flex-wrap items-start gap-1.5 rounded border border-slate-800/70 bg-slate-950/40 px-2 py-1 text-xs"
              >
                <span
                  className={`shrink-0 rounded px-1 text-[10px] font-semibold uppercase ${
                    supporting ? "bg-emerald-500/15 text-emerald-300" : "bg-red-500/15 text-red-300"
                  }`}
                >
                  {supporting ? "supports" : "contradicts"}
                </span>
                <span className="font-mono text-slate-500">{catalogItem?.id ?? item.sourceId}</span>
                <span className="min-w-0 flex-1 text-slate-300">
                  {catalogItem?.summary ?? item.summary ?? "(evidence detail unavailable)"}
                </span>
                {typeof catalogItem?.similarity === "number" ? (
                  <span className="text-slate-400">
                    ({(catalogItem.similarity * 100).toFixed(0)}% match)
                  </span>
                ) : typeof item.similarity === "number" ? (
                  <span className="text-slate-400">({(item.similarity * 100).toFixed(0)}% match)</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function RootCauseView({
  predictions,
  recommendations,
  evidence,
  evidenceCatalog,
  groundTruth = null,
  emptyEvidenceMessage = "No evidence cited for this candidate.",
  onExpandedEvidenceChange,
}: RootCauseViewProps) {
  const sortedPredictions = useMemo(
    () => [...predictions].sort((a, b) => a.rank - b.rank),
    [predictions],
  );
  const sortedRecommendations = useMemo(
    () => [...recommendations].sort((a, b) => a.priority - b.priority),
    [recommendations],
  );
  const catalogByKey = useMemo(() => {
    const map = new Map<string, EvidenceCatalogItem>();
    for (const item of evidenceCatalog) {
      map.set(catalogKey(item.sourceType, item.sourceId), item);
    }
    return map;
  }, [evidenceCatalog]);
  const evidenceByPrediction = useMemo(() => {
    const map = new Map<string, Evidence[]>();
    for (const item of evidence) {
      const list = map.get(item.predictionId) ?? [];
      list.push(item);
      map.set(item.predictionId, list);
    }
    return map;
  }, [evidence]);

  const [expandedId, setExpandedId] = useState<string | null>(
    () => sortedPredictions[0]?.id ?? null,
  );
  const [completedActions, setCompletedActions] = useState<Set<string>>(() => new Set());
  const [copiedActionId, setCopiedActionId] = useState<string | null>(null);

  const effectiveExpandedId =
    expandedId && sortedPredictions.some((prediction) => prediction.id === expandedId)
      ? expandedId
      : sortedPredictions[0]?.id ?? null;

  useEffect(() => {
    if (!onExpandedEvidenceChange) return;
    const items = effectiveExpandedId ? evidenceByPrediction.get(effectiveExpandedId) ?? [] : [];
    const evidenceItems = items.map((item) => {
      const key = catalogKey(item.sourceType, item.sourceId);
      const catalogItem = catalogByKey.get(key);
      const summary = catalogItem?.summary ?? item.summary;
      const similarity = catalogItem?.similarity ?? item.similarity;
      return {
        key,
        sourceType: item.sourceType,
        sourceId: item.sourceId,
        ...(summary ? { summary } : {}),
        ...(typeof similarity === "number" ? { similarity } : {}),
      };
    });
    onExpandedEvidenceChange({
      predictionId: effectiveExpandedId,
      evidenceKeys: evidenceItems.map((item) => item.key),
      items: evidenceItems,
    });
  }, [effectiveExpandedId, evidenceByPrediction, catalogByKey, onExpandedEvidenceChange]);

  const verdict = evaluateVerdict(sortedPredictions, groundTruth);
  const nearTie = isNearTie(sortedPredictions);

  function toggleAction(id: string): void {
    setCompletedActions((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function copyAction(recommendation: Recommendation): Promise<void> {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(recommendation.action);
      }
      setCopiedActionId(recommendation.id);
    } catch {
      setCopiedActionId(null);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {verdict.label || nearTie ? (
        <div className="flex flex-wrap items-center gap-2">
          {verdict.label ? (
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${verdict.className}`}
            >
              {verdict.label}
            </span>
          ) : null}
          {nearTie ? (
            <span
              role="status"
              className="inline-flex items-center rounded-full border border-amber-500/50 bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-200"
            >
              Low confidence — near tie
            </span>
          ) : null}
        </div>
      ) : null}

      <div>
        <h3 className="mb-3 text-sm font-semibold text-slate-200">Ranked candidates</h3>
        <div className="flex flex-col gap-3">
          {sortedPredictions.map((prediction) => {
            const predictionEvidence = evidenceByPrediction.get(prediction.id) ?? [];
            const isExpanded = effectiveExpandedId === prediction.id;
            const matchesTruth = isGroundTruthMatch(prediction.rootCause, groundTruth);
            const scorePercent = Math.max(0, Math.min(100, Math.round(prediction.confidence * 100)));
            const panelId = `candidate-panel-${prediction.id}`;
            return (
              <div
                key={prediction.id}
                data-ground-truth={matchesTruth ? "true" : undefined}
                className={`rounded-lg border ${
                  matchesTruth
                    ? "border-emerald-500/60 bg-emerald-500/5"
                    : isExpanded
                      ? "border-sky-500/40 bg-slate-900/40"
                      : "border-slate-800 bg-slate-900/30"
                }`}
              >
                <button
                  type="button"
                  onClick={() => setExpandedId(isExpanded ? null : prediction.id)}
                  aria-expanded={isExpanded}
                  aria-controls={panelId}
                  className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg px-4 py-3 text-left"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs font-bold text-slate-200">
                      {prediction.rank}
                    </span>
                    <span className="font-medium text-slate-100">{prediction.rootCause}</span>
                    {matchesTruth ? (
                      <span className="rounded-full border border-emerald-500/50 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-200">
                        Ground truth
                      </span>
                    ) : null}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="text-xs text-slate-400">Score</span>
                    <span
                      role="progressbar"
                      aria-label={`${prediction.rootCause} score`}
                      aria-valuenow={Number(prediction.confidence.toFixed(2))}
                      aria-valuemin={0}
                      aria-valuemax={1}
                      className="h-2 w-24 overflow-hidden rounded-full bg-slate-800"
                    >
                      <span
                        className={`block h-full rounded-full ${
                          matchesTruth ? "bg-emerald-400" : "bg-sky-400"
                        }`}
                        style={{ width: `${scorePercent}%` }}
                      />
                    </span>
                    <span
                      title="Evidence coverage + retrieval similarity + historical match + verifier agreement, minus contradiction penalty. Not a calibrated probability."
                      className="w-10 text-right font-mono text-xs tabular-nums text-slate-100"
                    >
                      {prediction.confidence.toFixed(2)}
                    </span>
                    <span aria-hidden className="text-xs text-slate-400">
                      {isExpanded ? "▾" : "▸"}
                    </span>
                  </span>
                </button>

                {isExpanded ? (
                  <div id={panelId} className="border-t border-slate-800/70 px-4 py-3">
                    {predictionEvidence.length === 0 ? (
                      <p className="text-xs text-slate-500">{emptyEvidenceMessage}</p>
                    ) : (
                      <div className="grid gap-3 sm:grid-cols-2">
                        {EVIDENCE_GROUPS.map((group) => (
                          <EvidenceGroup
                            key={group.sourceType}
                            label={group.label}
                            items={predictionEvidence.filter(
                              (item) => item.sourceType === group.sourceType,
                            )}
                            catalogByKey={catalogByKey}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      {sortedRecommendations.length > 0 ? (
        <div>
          <h3 className="mb-3 text-sm font-semibold text-slate-200">Recommended actions</h3>
          <ol className="flex flex-col gap-2">
            {sortedRecommendations.map((recommendation) => {
              const done = completedActions.has(recommendation.id);
              return (
                <li
                  key={recommendation.id}
                  className="flex items-start gap-3 rounded-md border border-slate-800 bg-slate-900/30 px-3 py-2 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={done}
                    onChange={() => toggleAction(recommendation.id)}
                    aria-label={`Mark action done: ${recommendation.action}`}
                    className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-sky-500"
                  />
                  <PriorityChip priority={recommendation.priority} />
                  <span className={`min-w-0 flex-1 ${done ? "text-slate-500 line-through" : "text-slate-200"}`}>
                    {recommendation.action}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyAction(recommendation)}
                    aria-label={`Copy action: ${recommendation.action}`}
                    className="shrink-0 rounded border border-slate-700 px-2 py-0.5 text-xs text-slate-300 transition-colors hover:border-sky-500/50 hover:text-sky-200"
                  >
                    {copiedActionId === recommendation.id ? "Copied" : "Copy"}
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
    </div>
  );
}
