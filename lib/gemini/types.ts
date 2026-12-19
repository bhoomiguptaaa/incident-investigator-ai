import type { EvidenceSourceType } from "@/lib/types";

export interface EvidenceCatalogItem {
  id: string;
  sourceType: EvidenceSourceType;
  sourceId: string;
  summary: string;
  similarity?: number;
}

export interface RawCandidate {
  rootCause: string;
  score: number;
  supportingEvidenceIds: string[];
  contradictingEvidenceIds: string[];
}

export interface GenerateCandidatesInput {
  incidentSummary: string;
  evidenceCatalog: EvidenceCatalogItem[];
  maxCandidates: number;
  /**
   * Optional compact service dependency topology block. When present, the
   * prompt tells the model to rank upstream faulting services ahead of
   * downstream callers reporting cascade symptoms.
   */
  serviceTopology?: string;
  /**
   * When provided, the model is instructed to choose `rootCause` only from
   * this closed set (this app's evaluation harness does exact-string
   * matching against these same slugs, so free-text output can never score
   * above zero). Omit for callers with no closed label set to constrain to.
   */
  validRootCauses?: string[];
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  thinkingTokens: number;
  totalTokens: number;
}

export interface GenerateCandidatesOutput {
  candidates: RawCandidate[];
  usage?: TokenUsage;
  modelVersion?: string;
}

export interface VerifyCandidateInput {
  incidentSummary: string;
  candidate: RawCandidate;
  evidenceCatalog: EvidenceCatalogItem[];
}

export interface VerifyCandidateOutput {
  confirmedEvidenceIds: string[];
  usage?: TokenUsage;
  modelVersion?: string;
}

export interface GenerateActionsInput {
  incidentSummary: string;
  finalRootCause: string;
  evidenceCatalog: EvidenceCatalogItem[];
}

export interface GenerateActionsOutput {
  actions: string[];
  usage?: TokenUsage;
  modelVersion?: string;
}

export interface LLMProvider {
  readonly name: string;
  readonly model?: string;
  /** Demo-mode only: why a live Gemini call fell back to the mock provider. */
  readonly fallbackReason?: string;
  generateCandidates(input: GenerateCandidatesInput): Promise<GenerateCandidatesOutput>;
  verifyCandidate(input: VerifyCandidateInput): Promise<VerifyCandidateOutput>;
  generateActions(input: GenerateActionsInput): Promise<GenerateActionsOutput>;
}

export interface EmbeddingProvider {
  readonly name: string;
  readonly model?: string;
  /** Demo-mode only: why a live Gemini call fell back to the mock provider. */
  readonly fallbackReason?: string;
  embed(texts: string[]): Promise<number[][]>;
}
