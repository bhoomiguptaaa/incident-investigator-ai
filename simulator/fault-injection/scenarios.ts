import type { FaultInjectionResult, GroundTruthManifest } from "@/simulator/types";
import { FAULT_REGISTRY, FAULT_SLUGS } from "@/simulator/fault-injection/index";
import { makeLogEvent, makeMetricEvent, offsetTimestamp } from "@/simulator/fault-injection/helpers";
import { seededRng } from "@/simulator/random";
import { SERVICE_IDS } from "@/simulator/services/graph";

export type HardScenario = "standard" | "multi_fault" | "noisy_logs" | "red_herring" | "combined";

export const HARD_SCENARIO_CYCLE: HardScenario[] = [
  "standard",
  "multi_fault",
  "noisy_logs",
  "red_herring",
  "combined",
  "multi_fault",
  "noisy_logs",
  "red_herring",
  "standard",
];

const BENIGN_INFO_TEMPLATES = [
  "health check ok",
  "request routed successfully",
  "background cache warm completed",
  "config refresh no-op",
  "metrics scrape completed",
  "session token refreshed",
];

const BENIGN_WARN_TEMPLATES = [
  "retry budget below configured soft threshold",
  "slow consumer lag within tolerance",
  "deprecated client header accepted",
  "optional analytics batch delayed",
];

const RED_HERRING_ERROR_TEMPLATES = [
  "legacy webhook signature check failed",
  "optional analytics export failed",
  "non-critical thumbnail regeneration error",
  "deprecated v1 client received 404",
];

function mergeResults(primary: FaultInjectionResult, extraLogs: FaultInjectionResult["logEvents"], extraMetrics: FaultInjectionResult["metricEvents"], manifestPatch: Partial<GroundTruthManifest>): FaultInjectionResult {
  return {
    logEvents: [...primary.logEvents, ...extraLogs],
    metricEvents: [...primary.metricEvents, ...extraMetrics],
    manifest: { ...primary.manifest, ...manifestPatch },
  };
}

function withMultiFault(
  incidentId: string,
  startedAt: Date,
  primaryFault: string,
  primary: FaultInjectionResult,
  rng: () => number,
): FaultInjectionResult {
  const candidates = FAULT_SLUGS.filter((slug) => slug !== primaryFault);
  const secondarySlug = candidates[Math.floor(rng() * candidates.length)] ?? FAULT_SLUGS[0]!;
  const secondaryInject = FAULT_REGISTRY[secondarySlug]!;
  const secondaryStart = new Date(startedAt.getTime() + 90_000);
  const secondary = secondaryInject(incidentId, secondaryStart);

  const affected = new Set([
    ...primary.manifest.affectedServices,
    secondary.manifest.rootService,
    ...secondary.manifest.affectedServices,
  ]);
  return mergeResults(primary, secondary.logEvents, secondary.metricEvents, {
    affectedServices: [...affected],
    scenario: primary.manifest.scenario === "combined" ? "combined" : "multi_fault",
    secondaryFaults: [secondarySlug],
  });
}

function withNoisyLogs(
  incidentId: string,
  startedAt: Date,
  primary: FaultInjectionResult,
  rng: () => number,
): FaultInjectionResult {
  const logs = [...primary.logEvents];
  const eventCount = 72;
  for (let i = 0; i < eventCount; i += 1) {
    const service = SERVICE_IDS[Math.floor(rng() * SERVICE_IDS.length)] ?? SERVICE_IDS[0]!;
    const isWarn = rng() < 0.35;
    const templates = isWarn ? BENIGN_WARN_TEMPLATES : BENIGN_INFO_TEMPLATES;
    const template = templates[Math.floor(rng() * templates.length)] ?? templates[0]!;
    const offsetSeconds = Math.floor(rng() * 1200);
    logs.push(
      makeLogEvent({
        incidentId,
        timestamp: offsetTimestamp(startedAt, offsetSeconds),
        service,
        level: isWarn ? "warn" : "info",
        template,
        count: 1 + Math.floor(rng() * 4),
      }),
    );
  }
  return mergeResults(primary, logs.slice(primary.logEvents.length), [], {
    scenario: primary.manifest.scenario === "combined" ? "combined" : "noisy_logs",
  });
}

function withRedHerring(
  incidentId: string,
  startedAt: Date,
  primary: FaultInjectionResult,
  rng: () => number,
): FaultInjectionResult {
  const related = new Set([primary.manifest.rootService, ...primary.manifest.affectedServices]);
  const unrelated = SERVICE_IDS.filter((service) => !related.has(service));
  const pool = unrelated.length > 0 ? unrelated : SERVICE_IDS;
  const redHerringService = pool[Math.floor(rng() * pool.length)] ?? pool[0]!;

  const logs = [...primary.logEvents];
  for (let i = 0; i < 7; i += 1) {
    const template = RED_HERRING_ERROR_TEMPLATES[Math.floor(rng() * RED_HERRING_ERROR_TEMPLATES.length)]!;
    logs.push(
      makeLogEvent({
        incidentId,
        timestamp: offsetTimestamp(startedAt, 120 + Math.floor(rng() * 900)),
        service: redHerringService,
        level: i % 2 === 0 ? "error" : "warn",
        template,
        count: 1 + Math.floor(rng() * 4),
      }),
    );
  }

  const extraMetrics: FaultInjectionResult["metricEvents"] = [];
  for (let i = 0; i < 12; i += 1) {
    const isSpike = i >= 4 && i <= 6;
    const value = isSpike ? 18 + rng() * 12 : 0.2 + rng() * 0.4;
    extraMetrics.push(
      makeMetricEvent({
        incidentId,
        timestamp: offsetTimestamp(startedAt, 160 + i * 35),
        service: redHerringService,
        metric: "error_rate",
        value,
      }),
    );
  }

  const existingRedHerrings = primary.manifest.redHerringServices ?? [];
  return mergeResults(primary, logs.slice(primary.logEvents.length), extraMetrics, {
    scenario: primary.manifest.scenario === "combined" ? "combined" : "red_herring",
    redHerringServices: [...new Set([...existingRedHerrings, redHerringService])],
  });
}

/**
 * Applies a harder evaluation scenario on top of a primary fault injection:
 * - multi_fault: a second overlapping fault injector runs on top of the primary one.
 * - noisy_logs: many extra benign info/warn chatter events across services.
 * - red_herring: benign warning/error spikes and an error_rate pulse on an
 *   unrelated service to mislead naive heuristics.
 * - combined: all three above in sequence.
 */
export function applyScenario(params: {
  incidentId: string;
  startedAt: Date;
  primaryFault: string;
  primary: FaultInjectionResult;
  scenario: HardScenario;
}): FaultInjectionResult {
  const { incidentId, startedAt, primaryFault, scenario } = params;
  if (scenario === "standard") return params.primary;
  const rng = seededRng(incidentId, `scenario:${scenario}`);

  let result = params.primary;
  if (scenario === "multi_fault" || scenario === "combined") {
    result = withMultiFault(incidentId, startedAt, primaryFault, result, rng);
  }
  if (scenario === "noisy_logs" || scenario === "combined") {
    result = withNoisyLogs(incidentId, startedAt, result, rng);
  }
  if (scenario === "red_herring" || scenario === "combined") {
    result = withRedHerring(incidentId, startedAt, result, rng);
  }
  if (scenario === "combined") {
    result = { ...result, manifest: { ...result.manifest, scenario: "combined" } };
  }
  return result;
}
