import { describe, it, expect } from "vitest";
import { generateOneIncident, parseGenerateCliArgs } from "../../scripts/generate-incidents";
import { HARD_SCENARIO_CYCLE, applyScenario } from "@/simulator/fault-injection/scenarios";
import { FAULT_SLUGS } from "@/simulator/fault-injection/index";
import { INCIDENT_STATUSES } from "@/lib/types";

describe("generateOneIncident", () => {
  it("builds a consistent incident + manifest + events bundle for every fault type", () => {
    for (const fault of FAULT_SLUGS) {
      const incidentId = `INC-UNIT-${fault}`;
      const generated = generateOneIncident(fault, incidentId);

      expect(generated.incident.id).toBe(incidentId);
      expect(generated.incident.rootCauseTruth).toBe(fault);
      expect(INCIDENT_STATUSES).toContain(generated.incident.status);
      if (generated.incident.status === "resolved") {
        expect(generated.incident.resolvedAt).not.toBeNull();
        expect(new Date(generated.incident.resolvedAt!).getTime()).toBeGreaterThan(
          new Date(generated.incident.startedAt).getTime(),
        );
      } else {
        expect(generated.incident.resolvedAt).toBeNull();
      }
      // The title must never be a direct restatement of the fault slug --
      // that's exactly the label leak this dataset must avoid.
      expect(generated.incident.title.toLowerCase()).not.toContain(fault.replace(/_/g, " "));
      expect(generated.incident.affectedServices).toEqual(generated.manifest.affectedServices);
      expect(generated.manifest.fault).toBe(fault);

      for (const e of [...generated.logEvents, ...generated.metricEvents]) {
        expect(e.incidentId).toBe(incidentId);
      }

      // Merged baseline + fault signal should be a healthy amount of data.
      expect(generated.logEvents.length).toBeGreaterThan(10);
      expect(generated.metricEvents.length).toBeGreaterThan(20);

      // Events should be sorted by timestamp.
      const timestamps = [...generated.logEvents, ...generated.metricEvents].map((e) => e.timestamp);
      // (not globally sorted since logs/metrics are separate arrays, but each array itself is sorted)
      const logTimestamps = generated.logEvents.map((e) => e.timestamp);
      const sortedLogTimestamps = [...logTimestamps].sort();
      expect(logTimestamps).toEqual(sortedLogTimestamps);
      const metricTimestamps = generated.metricEvents.map((e) => e.timestamp);
      const sortedMetricTimestamps = [...metricTimestamps].sort();
      expect(metricTimestamps).toEqual(sortedMetricTimestamps);
      expect(timestamps.length).toBeGreaterThan(0);
    }
  });

  it("is deterministic for the same fault + incident id", () => {
    const a = generateOneIncident("memory_leak", "INC-UNIT-DETERMINISM");
    const b = generateOneIncident("memory_leak", "INC-UNIT-DETERMINISM");
    expect(a.incident.startedAt).toBe(b.incident.startedAt);
    expect(a.incident.resolvedAt).toBe(b.incident.resolvedAt);
    expect(a.metricEvents.map((m) => m.value)).toEqual(b.metricEvents.map((m) => m.value));
  });

  it("varies start times across different incident ids for the same fault", () => {
    const a = generateOneIncident("cpu_spike", "INC-UNIT-A");
    const b = generateOneIncident("cpu_spike", "INC-UNIT-B");
    expect(a.incident.startedAt).not.toBe(b.incident.startedAt);
  });

  it("does not use a fixed 1:1 title or severity per fault type (no label leakage)", () => {
    const titles = new Set<string>();
    const severities = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const generated = generateOneIncident("db_connection_pool_exhaustion", `INC-UNIT-LEAK-${i}`);
      titles.add(generated.incident.title);
      severities.add(generated.incident.severity);
    }
    expect(titles.size).toBeGreaterThan(1);
    expect(severities.size).toBeGreaterThan(1);
  });
});

describe("harder scenarios", () => {
  it("injects a secondary fault for multi_fault with manifest metadata", () => {
    const standard = generateOneIncident("memory_leak", "INC-SCENARIO-STD");
    const multi = generateOneIncident("memory_leak", "INC-SCENARIO-STD", { scenario: "multi_fault" });
    expect(multi.manifest.scenario).toBe("multi_fault");
    expect(multi.manifest.secondaryFaults?.length).toBe(1);
    expect(multi.manifest.secondaryFaults?.[0]).not.toBe("memory_leak");
    expect(multi.logEvents.length).toBeGreaterThan(standard.logEvents.length);
    expect(multi.metricEvents.length).toBeGreaterThan(standard.metricEvents.length);
  });

  it("adds high-volume benign info/warn chatter for noisy_logs", () => {
    const standard = generateOneIncident("cpu_spike", "INC-SCENARIO-NOISE");
    const noisy = generateOneIncident("cpu_spike", "INC-SCENARIO-NOISE", { scenario: "noisy_logs" });
    expect(noisy.manifest.scenario).toBe("noisy_logs");
    expect(noisy.logEvents.length - standard.logEvents.length).toBeGreaterThanOrEqual(72);
    const benign = noisy.logEvents.filter((e) => /health check|retry budget|metrics scrape|background cache/i.test(e.template));
    expect(benign.length).toBeGreaterThan(0);
    expect(noisy.manifest.secondaryFaults).toBeUndefined();
  });

  it("adds red-herring error spikes on a service unrelated to the root cause", () => {
    const primary = generateOneIncident("redis_unavailable", "INC-SCENARIO-HERRING");
    const scenarioResult = applyScenario({
      incidentId: "INC-SCENARIO-HERRING",
      startedAt: new Date(primary.incident.startedAt),
      primaryFault: "redis_unavailable",
      primary: {
        logEvents: primary.logEvents,
        metricEvents: primary.metricEvents,
        manifest: primary.manifest,
      },
      scenario: "red_herring",
    });
    expect(scenarioResult.manifest.scenario).toBe("red_herring");
    expect(scenarioResult.manifest.redHerringServices?.length).toBe(1);
    const redService = scenarioResult.manifest.redHerringServices![0]!;
    expect(primary.manifest.affectedServices).not.toContain(redService);
    expect(primary.manifest.rootService).not.toBe(redService);
    const redErrors = scenarioResult.logEvents.filter((e) => e.service === redService && (e.level === "error" || e.level === "warn"));
    expect(redErrors.length).toBeGreaterThan(0);
    const redMetrics = scenarioResult.metricEvents.filter((e) => e.service === redService && e.metric === "error_rate");
    expect(redMetrics.length).toBe(12);
    expect(Math.max(...redMetrics.map((e) => e.value))).toBeGreaterThan(15);
  });

  it("combines all three harder mechanisms and preserves the scenario label", () => {
    const combined = generateOneIncident("bad_config_deploy", "INC-SCENARIO-COMBINED", { scenario: "combined" });
    expect(combined.manifest.scenario).toBe("combined");
    expect(combined.manifest.secondaryFaults?.length).toBe(1);
    expect(combined.manifest.redHerringServices?.length).toBe(1);
    const standard = generateOneIncident("bad_config_deploy", "INC-SCENARIO-COMBINED");
    expect(combined.logEvents.length).toBeGreaterThan(standard.logEvents.length + 70);
  });

  it("cycles difficult scenarios across seeds and count in multi-seed mode", () => {
    expect(HARD_SCENARIO_CYCLE).toContain("multi_fault");
    expect(HARD_SCENARIO_CYCLE).toContain("noisy_logs");
    expect(HARD_SCENARIO_CYCLE).toContain("red_herring");
    const generated = generateOneIncident("db_slow_query", "INC-SEED-3", {
      scenario: HARD_SCENARIO_CYCLE[8],
      seed: 3,
    });
    expect(generated.manifest.seed).toBe(3);
    expect(generated.manifest.scenario).toBe("standard");
  });
});

describe("parseGenerateCliArgs", () => {
  it("preserves legacy defaults without --seeds", () => {
    expect(parseGenerateCliArgs([])).toEqual({ seeds: null, perSeedCount: 7 });
  });

  it("expands --seeds 3 into seeds 1..3 and honors --count", () => {
    expect(parseGenerateCliArgs(["--seeds", "3", "--count", "9"])).toEqual({
      seeds: [1, 2, 3],
      perSeedCount: 9,
    });
  });

  it("parses comma lists and inline equals forms", () => {
    expect(parseGenerateCliArgs(["--seeds=11,22,33", "--count=9"])).toEqual({
      seeds: [11, 22, 33],
      perSeedCount: 9,
    });
    expect(parseGenerateCliArgs(["--seeds", "2"])).toEqual({ seeds: [1, 2], perSeedCount: 9 });
  });

  it("rejects invalid seed and count values", () => {
    expect(() => parseGenerateCliArgs(["--seeds", "0"])).toThrow(/Invalid value for --seeds/);
    expect(() => parseGenerateCliArgs(["--seeds", "1,x"])).toThrow(/Invalid value for --seeds/);
    expect(() => parseGenerateCliArgs(["--seeds", "2", "--count", "-1"])).toThrow(/Invalid value for --count/);
  });
});
