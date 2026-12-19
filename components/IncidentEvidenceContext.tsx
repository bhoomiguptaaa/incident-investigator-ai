"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { ExpandedEvidenceState } from "@/components/RootCauseView";

interface IncidentEvidenceContextValue {
  expanded: ExpandedEvidenceState;
  setExpanded: (state: ExpandedEvidenceState) => void;
}

const IncidentEvidenceContext = createContext<IncidentEvidenceContextValue | null>(null);

export function IncidentEvidenceProvider({ children }: { children: ReactNode }) {
  const [expanded, setExpandedState] = useState<ExpandedEvidenceState>({
    predictionId: null,
    evidenceKeys: [],
  });

  const setExpanded = useCallback((next: ExpandedEvidenceState) => {
    setExpandedState((previous) => {
      const samePrediction = previous.predictionId === next.predictionId;
      const sameKeys =
        previous.evidenceKeys.length === next.evidenceKeys.length &&
        previous.evidenceKeys.every((key, index) => key === next.evidenceKeys[index]);
      if (samePrediction && sameKeys) return previous;
      return next;
    });
  }, []);

  const value = useMemo(() => ({ expanded, setExpanded }), [expanded, setExpanded]);

  return (
    <IncidentEvidenceContext.Provider value={value}>
      {children}
    </IncidentEvidenceContext.Provider>
  );
}

export function useIncidentEvidence(): IncidentEvidenceContextValue | null {
  return useContext(IncidentEvidenceContext);
}
