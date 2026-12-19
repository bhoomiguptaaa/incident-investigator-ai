import { SERVICE_DEPENDENCIES } from "@/simulator/services/graph";
import { detectAnomalies } from "@/lib/investigation/anomaly-detector";
import type { Incident, LogEvent, MetricEvent } from "@/lib/types";

/**
 * Directed service dependency graph used for root-cause ranking.
 *
 * Edge direction follows the call direction: `gateway -> checkout-service`
 * means gateway calls checkout-service. The target of an edge is the
 * "upstream" dependency (closer to the root cause); the source is the
 * "downstream" caller that mostly reports cascade symptoms (502, timeout,
 * elevated latency).
 */
export interface TopologyEdge {
  sourceService: string;
  targetService: string;
  callCount?: number;
  errorCount?: number;
}

export interface ServiceTopology {
  nodes: string[];
  edges: TopologyEdge[];
  source: "telemetry" | "static";
  /** service -> services it calls (upstream dependencies). */
  outgoing: Map<string, string[]>;
  /** service -> services that call it (downstream callers). */
  incoming: Map<string, string[]>;
}

export interface RootCauseServiceRanking {
  service: string;
  score: number;
  upstream: string[];
  downstream: string[];
  rank: number;
}

const CASCADE_DISCOUNT = 0.3;

function normalizeEdges(edges: readonly TopologyEdge[]): TopologyEdge[] {
  const byKey = new Map<string, TopologyEdge>();
  for (const edge of edges) {
    const sourceService = edge.sourceService.trim();
    const targetService = edge.targetService.trim();
    if (!sourceService || !targetService || sourceService === targetService) continue;
    const key = `${sourceService}\u0000${targetService}`;
    const existing = byKey.get(key);
    if (existing) {
      if (typeof edge.callCount === "number") {
        existing.callCount = (existing.callCount ?? 0) + edge.callCount;
      }
      if (typeof edge.errorCount === "number") {
        existing.errorCount = (existing.errorCount ?? 0) + edge.errorCount;
      }
    } else {
      byKey.set(key, { ...edge, sourceService, targetService });
    }
  }
  return [...byKey.values()].sort(
    (a, b) =>
      a.sourceService.localeCompare(b.sourceService) || a.targetService.localeCompare(b.targetService),
  );
}

function buildAdjacency(edges: TopologyEdge[], direction: "outgoing" | "incoming"): Map<string, string[]> {
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const from = direction === "outgoing" ? edge.sourceService : edge.targetService;
    const to = direction === "outgoing" ? edge.targetService : edge.sourceService;
    const list = adjacency.get(from) ?? [];
    list.push(to);
    adjacency.set(from, list);
  }
  for (const [key, list] of adjacency) {
    adjacency.set(key, [...new Set(list)].sort());
  }
  return adjacency;
}

/**
 * Builds the topology from parsed telemetry edges. Falls back to the static
 * simulator service map when no valid telemetry edge is available.
 */
export function buildServiceTopology(edges?: readonly TopologyEdge[] | null): ServiceTopology {
  let normalized = normalizeEdges(edges ?? []);
  let source: ServiceTopology["source"] = "telemetry";
  if (normalized.length === 0) {
    normalized = normalizeEdges(
      SERVICE_DEPENDENCIES.map((dependency) => ({
        sourceService: dependency.sourceService,
        targetService: dependency.targetService,
      })),
    );
    source = "static";
  }

  const nodeSet = new Set<string>();
  for (const edge of normalized) {
    nodeSet.add(edge.sourceService);
    nodeSet.add(edge.targetService);
  }

  // Include nodes that only appear in isolated telemetry sets? No: a topology
  // needs edges to express relationships, so nodes come from edges only.
  return {
    nodes: [...nodeSet].sort(),
    edges: normalized,
    source,
    outgoing: buildAdjacency(normalized, "outgoing"),
    incoming: buildAdjacency(normalized, "incoming"),
  };
}

/** Cycle-safe reachability search; excludes the start service itself. */
function collectReachable(adjacency: Map<string, string[]>, start: string): string[] {
  const visited = new Set<string>([start]);
  const queue = [...(adjacency.get(start) ?? [])];
  const reachable = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    reachable.add(current);
    for (const next of adjacency.get(current) ?? []) {
      if (!visited.has(next)) queue.push(next);
    }
  }
  return [...reachable].sort();
}

/**
 * Services that `service` depends on (transitive call targets, upstream
 * root-cause side). Safe when the graph contains cycles.
 */
export function upstreamServicesOf(topology: ServiceTopology, service: string): string[] {
  return collectReachable(topology.outgoing, service);
}

/**
 * Services that depend on `service` (transitive callers, downstream cascade
 * side). Safe when the graph contains cycles.
 */
export function downstreamServicesOf(topology: ServiceTopology, service: string): string[] {
  return collectReachable(topology.incoming, service);
}

/**
 * Normalizes per-service fault signals into a [0, 1] root-cause weight.
 * A service whose upstream dependency also has a positive signal is treated
 * as a likely downstream caller (cascade symptom) and discounted.
 */
const LOG_SIGNAL_WEIGHTS: Record<LogEvent["level"], number> = {
  debug: 0,
  info: 0,
  warn: 1,
  error: 2,
  fatal: 3,
};

/** Per-service fault signal from log severity and anomalous metric windows. */
export function computeServiceSignals(
  logEvents: LogEvent[],
  metricEvents: MetricEvent[],
): Map<string, number> {
  const signals = new Map<string, number>();
  const add = (service: string, value: number) => {
    if (!(value > 0)) return;
    signals.set(service, (signals.get(service) ?? 0) + value);
  };
  for (const event of logEvents) {
    add(event.service, LOG_SIGNAL_WEIGHTS[event.level] * event.count);
  }
  for (const interval of detectAnomalies(metricEvents).intervals) {
    add(interval.service, Math.min(10, interval.maxZScore) * interval.anomalousPoints);
  }
  return signals;
}

/**
 * Normalizes per-service fault signals into a [0, 1] root-cause weight.
 * A service whose upstream dependency also has a positive signal is treated
 * as a likely downstream caller (cascade symptom) and discounted.
 */
export function computeServiceRootCauseWeights(
  topology: ServiceTopology,
  signals: ReadonlyMap<string, number>,
): Map<string, number> {
  const raw = new Map<string, number>();
  let max = 0;
  for (const [service, signal] of signals) {
    if (!(signal > 0)) continue;
    const upstream = upstreamServicesOf(topology, service);
    const hasFaultyDependency = upstream.some((dependency) => (signals.get(dependency) ?? 0) > 0);
    const weight = signal * (hasFaultyDependency ? CASCADE_DISCOUNT : 1);
    raw.set(service, weight);
    if (weight > max) max = weight;
  }
  if (max <= 0) return new Map();
  const normalized = new Map<string, number>();
  for (const [service, weight] of raw) normalized.set(service, weight / max);
  return normalized;
}

/**
 * Resolves which service(s) are faulting for an incident. Prefers a service
 * named by the ground-truth root cause (e.g. redis_unavailable -> redis),
 * then a service named in the title, then the top evidence-ranked service.
 */
export function resolveFaultingServices(params: {
  incident: Pick<Incident, "title" | "rootCauseTruth">;
  topology: ServiceTopology;
  ranking?: readonly RootCauseServiceRanking[];
}): string[] {
  const { incident, topology, ranking = [] } = params;
  const nodes = topology.nodes;
  const matchesService = (text: string, service: string): boolean => {
    const lower = text.toLowerCase();
    const id = service.toLowerCase();
    return lower.includes(id) || lower.includes(id.replace(/-service$/, ""));
  };
  const byTruth = incident.rootCauseTruth
    ? nodes.filter((service) => matchesService(incident.rootCauseTruth ?? "", service))
    : [];
  if (byTruth.length > 0) return byTruth;

  const byTitle = nodes.filter((service) => matchesService(incident.title, service));
  if (byTitle.length > 0) {
    const rankOrder = new Map(ranking.map((entry) => [entry.service, entry.rank]));
    const sorted = [...byTitle].sort(
      (a, b) => (rankOrder.get(a) ?? Infinity) - (rankOrder.get(b) ?? Infinity) || a.localeCompare(b),
    );
    return [sorted[0]!];
  }
  const top = ranking[0]?.service;
  return top ? [top] : [];
}

/** Ranks services with fault signals, upstream root-cause candidates first. */
export function rankRootCauseServices(
  topology: ServiceTopology,
  signals: ReadonlyMap<string, number>,
): RootCauseServiceRanking[] {
  const weights = computeServiceRootCauseWeights(topology, signals);
  return [...weights.entries()]
    .map(([service, score]) => ({
      service,
      score,
      upstream: upstreamServicesOf(topology, service),
      downstream: downstreamServicesOf(topology, service),
    }))
    .sort((a, b) => b.score - a.score || a.service.localeCompare(b.service))
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
}

/**
 * Compact topology block injected into the RCA prompt. Lists the edges and,
 * when available, the evidence-weighted root-cause service order.
 */
export function formatTopologyPromptBlock(
  topology: ServiceTopology,
  ranking: RootCauseServiceRanking[] = [],
): string {
  const lines: string[] = [
    `Service dependency topology (source: ${topology.source}; edge A -> B means A calls B, so B is the upstream dependency and A is the downstream caller):`,
  ];
  for (const edge of topology.edges) {
    const details: string[] = [];
    if (typeof edge.callCount === "number") details.push(`calls=${edge.callCount}`);
    if (typeof edge.errorCount === "number") details.push(`errors=${edge.errorCount}`);
    lines.push(`- ${edge.sourceService} -> ${edge.targetService}${details.length > 0 ? ` (${details.join(", ")})` : ""}`);
  }
  if (ranking.length > 0) {
    lines.push(
      `Evidence-weighted root-cause service order (upstream faulting services first): ${ranking
        .map((entry) => `${entry.service} (${entry.score.toFixed(2)})`)
        .join(" > ")}`,
    );
  }
  lines.push(
    "Prefer root causes on upstream faulting services. Downstream callers that only report 502, timeout, or latency cascades are likely symptoms, not the root cause.",
  );
  return lines.join("\n");
}
