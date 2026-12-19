import type { Prediction, ServiceDependency } from "@/lib/types";

export const NEAR_TIE_THRESHOLD = 0.05;

export type VerdictKind = "top1" | "top3" | "miss" | "unknown";

export interface VerdictResult {
  kind: VerdictKind;
  label: string | null;
  matchedRank: number | null;
  className: string;
}

/** Normalizes a root-cause slug for exact-label comparison. */
export function normalizeRootCause(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

export function isGroundTruthMatch(rootCause: string, groundTruth: string | null | undefined): boolean {
  if (!groundTruth || groundTruth.trim().length === 0) return false;
  return normalizeRootCause(rootCause) === normalizeRootCause(groundTruth);
}

type RankedPrediction = Pick<Prediction, "rootCause" | "rank" | "confidence">;

/**
 * Compares the ranked candidates against the incident's ground truth (when
 * present) and returns the verdict badge label.
 */
export function evaluateVerdict(
  predictions: RankedPrediction[],
  groundTruth: string | null | undefined,
): VerdictResult {
  if (!groundTruth || groundTruth.trim().length === 0) {
    return { kind: "unknown", label: null, matchedRank: null, className: "" };
  }
  const sorted = [...predictions].sort((a, b) => a.rank - b.rank);
  if (sorted.length === 0) {
    return { kind: "unknown", label: null, matchedRank: null, className: "" };
  }

  const match = sorted.find((prediction) => isGroundTruthMatch(prediction.rootCause, groundTruth));
  if (!match || match.rank > 3) {
    return {
      kind: "miss",
      label: "Missed in top-3",
      matchedRank: match?.rank ?? null,
      className: "border-red-500/50 bg-red-500/15 text-red-200",
    };
  }
  if (match.rank === 1) {
    return {
      kind: "top1",
      label: "Ground truth #1",
      matchedRank: 1,
      className: "border-emerald-500/50 bg-emerald-500/15 text-emerald-200",
    };
  }
  return {
    kind: "top3",
    label: "Ground truth in top-3, not top-1",
    matchedRank: match.rank,
    className: "border-amber-500/50 bg-amber-500/15 text-amber-200",
  };
}

/**
 * True when the top two ranked candidates are within `threshold` (default
 * 0.05) of each other, which makes the #1 pick fragile.
 */
export function isNearTie(
  predictions: RankedPrediction[],
  threshold: number = NEAR_TIE_THRESHOLD,
): boolean {
  if (predictions.length < 2) return false;
  const sorted = [...predictions].sort((a, b) => a.rank - b.rank);
  const top = sorted[0];
  const second = sorted[1];
  if (!top || !second) return false;
  if (!Number.isFinite(top.confidence) || !Number.isFinite(second.confidence)) return false;
  return Math.abs(top.confidence - second.confidence) <= threshold + 1e-9;
}

/** Human-readable elapsed time; open incidents read "Ongoing". */
export function formatResolutionDuration(
  startedAt: string | null | undefined,
  resolvedAt: string | null | undefined,
): string {
  if (!resolvedAt) return "Ongoing";
  const start = startedAt ? new Date(startedAt).getTime() : Number.NaN;
  const end = new Date(resolvedAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "—";

  const ms = Math.max(0, end - start);
  const totalMinutes = Math.floor(ms / 60000);
  if (totalMinutes < 1) return "<1 min";
  if (totalMinutes < 60) return `${totalMinutes} min`;

  const totalHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (totalHours < 24) return minutes === 0 ? `${totalHours} h` : `${totalHours} h ${minutes} min`;

  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours === 0 ? `${days} d` : `${days} d ${hours} h`;
}

/**
 * Turns directed call edges (source calls target) into maximal horizontal
 * chains, e.g. gateway -> checkout-service -> payment-service -> postgres.
 * Cycle-safe; duplicates are removed.
 */
export function buildDependencyChains(edges: readonly ServiceDependency[]): string[][] {
  const adjacency = new Map<string, string[]>();
  const nodes = new Set<string>();
  const hasIncoming = new Set<string>();

  for (const edge of edges) {
    const source = edge.sourceService.trim();
    const target = edge.targetService.trim();
    if (!source || !target || source === target) continue;
    nodes.add(source);
    nodes.add(target);
    hasIncoming.add(target);
    const next = adjacency.get(source) ?? [];
    if (!next.includes(target)) next.push(target);
    adjacency.set(source, next);
  }
  for (const [key, list] of adjacency) {
    adjacency.set(key, [...list].sort());
  }
  if (nodes.size === 0) return [];

  const roots = [...nodes].filter((node) => !hasIncoming.has(node)).sort();
  const starts = roots.length > 0 ? roots : [...nodes].sort();
  const chains: string[][] = [];
  const seen = new Set<string>();

  const visit = (node: string, path: string[]): void => {
    const next = (adjacency.get(node) ?? []).filter((candidate) => !path.includes(candidate));
    if (next.length === 0) {
      const key = path.join("\u0000");
      if (!seen.has(key)) {
        seen.add(key);
        chains.push(path);
      }
      return;
    }
    for (const candidate of next) {
      visit(candidate, [...path, candidate]);
    }
  };

  for (const start of starts) {
    visit(start, [start]);
  }
  return chains;
}
