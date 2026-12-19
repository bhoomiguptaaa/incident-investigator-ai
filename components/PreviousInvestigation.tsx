"use client";

import { useCallback, useMemo } from "react";
import type { AnalysisRun, Evidence, Prediction, Recommendation } from "@/lib/types";
import { formatUtcDateTime } from "@/lib/format/date";
import { buildEvidenceCatalogFromEvidence } from "@/lib/investigation/persisted-evidence";
import { RootCauseView, type ExpandedEvidenceState } from "@/components/RootCauseView";
import { ProviderBadge } from "@/components/ProviderBadge";
import { useIncidentEvidence } from "@/components/IncidentEvidenceContext";

const EMPTY_EVIDENCE: Evidence[] = [];

interface PreviousInvestigationProps {
  analysisRun: AnalysisRun;
  predictions: Prediction[];
  recommendations: Recommendation[];
  evidence?: Evidence[];
  groundTruth?: string | null;
  onExpandedEvidenceChange?: (state: ExpandedEvidenceState) => void;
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
  evidence = EMPTY_EVIDENCE,
  groundTruth = null,
  onExpandedEvidenceChange,
}: PreviousInvestigationProps) {
  const evidenceCatalog = useMemo(() => buildEvidenceCatalogFromEvidence(evidence), [evidence]);
  const sharedEvidence = useIncidentEvidence();
  const setSharedEvidence = sharedEvidence?.setExpanded;
  const handleExpandedEvidenceChange = useCallback(
    (state: ExpandedEvidenceState) => {
      setSharedEvidence?.(state);
      onExpandedEvidenceChange?.(state);
    },
    [setSharedEvidence, onExpandedEvidenceChange],
  );

  return (
    <div className="mb-4 flex flex-col gap-3 rounded-lg border border-slate-800 bg-slate-900/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          Previous investigation
        </h3>
        <span className="flex items-center gap-2 text-xs text-slate-500">
          <ProviderBadge model={analysisRun.model} />
          <span>
            {analysisRun.model} · {formatUtcDateTime(analysisRun.createdAt)}
          </span>
        </span>
      </div>

      {predictions.length > 0 ? (
        <RootCauseView
          predictions={predictions}
          recommendations={recommendations}
          evidence={evidence}
          evidenceCatalog={evidenceCatalog}
          groundTruth={groundTruth}
          emptyEvidenceMessage="No persisted evidence rows for this prediction (older run before evidence detail was stored)."
          onExpandedEvidenceChange={handleExpandedEvidenceChange}
        />
      ) : recommendations.length > 0 ? (
        <RootCauseView
          predictions={[]}
          recommendations={recommendations}
          evidence={evidence}
          evidenceCatalog={evidenceCatalog}
          groundTruth={groundTruth}
          onExpandedEvidenceChange={handleExpandedEvidenceChange}
        />
      ) : null}
    </div>
  );
}
