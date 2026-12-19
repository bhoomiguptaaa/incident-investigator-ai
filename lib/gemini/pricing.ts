import type { TokenUsage } from "@/lib/gemini/types";

export interface ModelPricing {
  /** USD per 1,000,000 input tokens. */
  inputPer1MTokensUsd: number;
  /** USD per 1,000,000 standard output tokens (and thinking tokens unless overridden). */
  outputPer1MTokensUsd: number;
  /** Optional separate rate per 1,000,000 output+thinking tokens when thinking tokens are nonzero. */
  thinkingOutputPer1MTokensUsd?: number;
  /** Source / tier explanation for reporting. */
  note: string;
}

/**
 * Standard paid-tier Gemini API pricing per 1M tokens (USD) from
 * https://ai.google.dev/gemini-api/docs/pricing (checked 2026-12-14).
 * Free-tier calls cost $0 out-of-pocket; this table estimates equivalent
 * paid-tier production cost per investigation from measured token counts.
 */
export const GEMINI_MODEL_PRICING: Record<string, ModelPricing> = {
  "gemini-2.5-flash": {
    inputPer1MTokensUsd: 0.15,
    outputPer1MTokensUsd: 0.6,
    thinkingOutputPer1MTokensUsd: 3.5,
    note: "Gemini 2.5 Flash standard rate ($0.15/1M input, $0.60/1M non-thinking output, $3.50/1M thinking output)",
  },
  // Reported as the resolved backend for the gemini-2.5-flash alias, but cost
  // estimates use the requested model id (see scripts/evaluate.ts), so this
  // entry does not drive the historical gemini-2.5-flash report figures.
  "gemini-3.5-flash-lite": {
    inputPer1MTokensUsd: 0.3,
    outputPer1MTokensUsd: 2.5,
    note: "Gemini 3.5 Flash-Lite standard rate ($0.30/1M input, $2.50/1M output incl. thinking)",
  },
  "gemini-3.1-flash-lite": {
    inputPer1MTokensUsd: 0.25,
    outputPer1MTokensUsd: 1.5,
    note: "Gemini 3.1 Flash-Lite standard rate ($0.25/1M input, $1.50/1M output incl. thinking)",
  },
  // Preview alias rate; kept in sync with the GA gemini-3.1-flash-lite entry.
  "gemini-3.1-flash-lite-preview": {
    inputPer1MTokensUsd: 0.25,
    outputPer1MTokensUsd: 1.5,
    note: "Gemini 3.1 Flash-Lite Preview standard rate ($0.25/1M input, $1.50/1M output incl. thinking)",
  },
  "gemini-3.5-flash": {
    inputPer1MTokensUsd: 0.75,
    outputPer1MTokensUsd: 3.75,
    note: "Gemini 3.5/3.6 Flash introductory rate ($0.75/1M input, $3.75/1M output incl. thinking)",
  },
  "gemini-3.6-flash": {
    inputPer1MTokensUsd: 0.75,
    outputPer1MTokensUsd: 3.75,
    note: "Gemini 3.6 Flash introductory rate through 2026-12-31 ($0.75/1M input, $3.75/1M output incl. thinking)",
  },
  "gemini-3.7-flash": {
    inputPer1MTokensUsd: 0.75,
    outputPer1MTokensUsd: 3.75,
    note: "Gemini 3.7 Flash introductory rate ($0.75/1M input, $3.75/1M output incl. thinking)",
  },
  "gemini-3.8-flash": {
    inputPer1MTokensUsd: 0.75,
    outputPer1MTokensUsd: 3.75,
    note: "Gemini 3.8 Flash introductory rate through 2026-12-31 ($0.75/1M input, $3.75/1M output incl. thinking)",
  },
  "gemini-flash-latest": {
    inputPer1MTokensUsd: 0.75,
    outputPer1MTokensUsd: 3.75,
    note: "Gemini Flash Latest rate ($0.75/1M input, $3.75/1M output incl. thinking)",
  },
  "gemini-4-hydrogen": {
    inputPer1MTokensUsd: 1.5,
    outputPer1MTokensUsd: 7.5,
    note: "Gemini 4 Hydrogen standard rate ($1.50/1M input, $7.50/1M output incl. thinking)",
  },
  "gemini-2.5-pro": {
    inputPer1MTokensUsd: 1.25,
    outputPer1MTokensUsd: 10.0,
    note: "Gemini 2.5 Pro <=200k prompt rate ($1.25/1M input, $10.00/1M output incl. thinking)",
  },
  "gemini-3.1-pro-preview": {
    inputPer1MTokensUsd: 2.0,
    outputPer1MTokensUsd: 12.0,
    note: "Gemini 3.1 Pro <=200k prompt rate ($2.00/1M input, $12.00/1M output incl. thinking)",
  },
  "gemini-embedding-001": {
    inputPer1MTokensUsd: 0.15,
    outputPer1MTokensUsd: 0,
    note: "Gemini Embedding 001 standard rate ($0.15/1M input)",
  },
  mock: {
    inputPer1MTokensUsd: 0,
    outputPer1MTokensUsd: 0,
    note: "Local deterministic mock ($0.00)",
  },
  "heuristic-baseline": {
    inputPer1MTokensUsd: 0,
    outputPer1MTokensUsd: 0,
    note: "Local deterministic non-LLM heuristic ($0.00)",
  },
};

export function getModelPricing(model: string): ModelPricing | null {
  const normalized = model.replace(/^models\//, "");
  return GEMINI_MODEL_PRICING[normalized] ?? null;
}

export function estimateTokenCostUsd(model: string, usage: TokenUsage): number {
  const pricing = getModelPricing(model);
  if (!pricing) return 0;

  const inputCost = (usage.promptTokens / 1_000_000) * pricing.inputPer1MTokensUsd;
  const outputTokens = usage.completionTokens + usage.thinkingTokens;
  const outputRate =
    usage.thinkingTokens > 0 && pricing.thinkingOutputPer1MTokensUsd !== undefined
      ? pricing.thinkingOutputPer1MTokensUsd
      : pricing.outputPer1MTokensUsd;
  const outputCost = (outputTokens / 1_000_000) * outputRate;

  return inputCost + outputCost;
}
