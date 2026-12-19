import type { AnalysisRun, Evidence, Prediction, Recommendation } from "@/lib/types";
import type { EvidenceCatalogItem } from "@/lib/gemini/types";
import { formatUtcDateTime } from "@/lib/format/date";
import { buildEvidenceCatalogFromEvidence } from "@/lib/investigation/persisted-evidence";

interface PreviousInvestigationProps {
  analysisRun: AnalysisRun;
  predictions: Prediction[];
  recommendations: Recommendation[];
  evidence?: Evidence[];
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
        const catalogItem = catalogByKey.get(`${item.sourceType}:${item.sourceId}`);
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

/**
 * Read-only summary of the most recent prior investigation, shown before
 * the user re-runs the pipeline. Reloads persisted evidence detail (summary
 * and retrieval similarity are stored on each evidence row), along with
 * predictions and recommendations, so refreshing the incident page keeps
 * the previous run's full evidence intact.
 */
export function PreviousInvestigation({
  analysisRun,
  predictions,
  recommendations,
  evidence = [],
}: PreviousInvestigationProps) {
  const sortedPredictions = [...predictions].sort((a, b) => a.rank - b.rank);
  const sortedRecommendations = [...recommendations].sort((a, b) => a.priority - b.priority);
  const catalogByKey = new Map<string, EvidenceCatalogItem>();
  for (const item of buildEvidenceCatalogFromEvidence(evidence)) {
    catalogByKey.set(`${item.sourceType}:${item.sourceId}`, item);
  }
  const evidenceByPrediction = new Map<string, Evidence[]>();
  for (const item of evidence) {
    const list = evidenceByPrediction.get(item.predictionId) ?? [];
    list.push(item);
    evidenceByPrediction.set(item.predictionId, list);
  }

  return (
    <div className="mb-4 flex flex-col gap-3 rounded-lg border border-slate-800 bg-slate-900/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          Previous investigation
        </h3>
        <span className="text-xs text-slate-500">
          {analysisRun.model} · {formatUtcDateTime(analysisRun.createdAt)}
        </span>
      </div>

      {sortedPredictions.length > 0 ? (
        <ol className="flex flex-col gap-1.5">
          {sortedPredictions.map((prediction) => (
            <li key={prediction.id} className="flex items-center gap-2 text-sm">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-800 text-xs font-bold text-slate-200">
                {prediction.rank}
              </span>
              <span className="text-slate-200">{prediction.rootCause}</span>
              <span className="text-xs text-slate-500">(score {prediction.confidence.toFixed(2)})</span>
            </li>
          ))}
        </ol>
      ) : null}

      {sortedPredictions.length > 0 ? (
        <div className="flex flex-col gap-3">
          {sortedPredictions.map((prediction) => {
            const predictionEvidence = evidenceByPrediction.get(prediction.id) ?? [];
            return (
              <div key={prediction.id} className="rounded-md border border-slate-800/70 bg-slate-950/30 p-3">
                <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-300">
                  <span>#{prediction.rank} {prediction.rootCause}</span>
                  <span className="font-normal text-slate-500">persisted evidence</span>
                </div>
                {predictionEvidence.length > 0 ? (
                  <div className="grid gap-3 sm:grid-cols-2">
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
                ) : (
                  <p className="text-xs text-slate-500">
                    No persisted evidence rows for this prediction (older run before evidence detail was stored).
                  </p>
                )}
              </div>
            );
          })}
        </div>
      ) : null}

      {sortedRecommendations.length > 0 ? (
        <div>
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Recommended actions
          </div>
          <ul className="flex flex-col gap-1">
            {sortedRecommendations.map((recommendation) => (
              <li key={recommendation.id} className="text-xs text-slate-400">
                P{recommendation.priority} — {recommendation.action}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
