import type { EvidenceCatalogItem } from "@/lib/gemini/types";
import type {
  AnalysisRun,
  Evidence,
  EvidenceSourceType,
  EvidenceSupportType,
  Prediction,
  Recommendation,
} from "@/lib/types";

export interface InvestigationApiResponse {
  analysisRun: AnalysisRun;
  predictions: Prediction[];
  evidence: Evidence[];
  recommendations: Recommendation[];
  evidenceCatalog: EvidenceCatalogItem[];
  finalRootCause: string;
  /** Demo-mode only: e.g. "Gemini 503 — fell back to mock". */
  fallbackReason?: string;
}

export interface StreamHypothesis {
  rootCause: string;
  confidence: number;
  rank: number;
  supportingEvidenceIds: string[];
  contradictingEvidenceIds: string[];
}

export interface StreamCitation {
  rootCause: string;
  supportType: EvidenceSupportType;
  sourceType: EvidenceSourceType;
  sourceId: string;
  summary: string;
}

export type InvestigationStreamEvent =
  | {
      type: "telemetry";
      incidentId: string;
      logEventCount: number;
      metricEventCount: number;
      anomalyCount: number;
      summary: string;
    }
  | {
      type: "context";
      incidentId: string;
      retrievedDocuments: number;
      similarIncidents: number;
      evidenceCatalogSize: number;
      rootCauseServices: Array<{ service: string; score: number; rank: number }>;
    }
  | {
      type: "hypotheses";
      incidentId: string;
      hypotheses: StreamHypothesis[];
      citations: StreamCitation[];
    }
  | {
      type: "keepalive";
      incidentId: string;
      timestamp: string;
    }
  | {
      type: "final";
      incidentId: string;
      report: InvestigationApiResponse;
    }
  | {
      type: "error";
      incidentId: string;
      error: string;
      code: "rate_limit" | "upstream" | "timeout" | "storage" | "unknown";
    };
