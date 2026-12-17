import { describe, it, expect } from "vitest";
import {
  buildServiceTopology,
  computeServiceRootCauseWeights,
  downstreamServicesOf,
  formatTopologyPromptBlock,
  rankRootCauseServices,
  upstreamServicesOf,
} from "@/lib/investigation/topology";

const chainEdges = [
  { sourceService: "gateway", targetService: "checkout-service" },
  { sourceService: "checkout-service", targetService: "payment-service" },
];

describe("service topology", () => {
  it("builds a directed graph from telemetry edges", () => {
    const topology = buildServiceTopology([
      ...chainEdges,
      { sourceService: "checkout-service", targetService: "checkout-service" },
      { sourceService: "payment-service", targetService: "postgres", callCount: 10, errorCount: 4 },
    ]);

    expect(topology.source).toBe("telemetry");
    expect(topology.nodes).toEqual(["checkout-service", "gateway", "payment-service", "postgres"]);
    expect(topology.edges).toHaveLength(3);
    expect(formatTopologyPromptBlock(topology)).toContain("payment-service -> postgres (calls=10, errors=4)");
  });

  it("falls back to the static simulator service map when no telemetry edges exist", () => {
    const topology = buildServiceTopology([]);

    expect(topology.source).toBe("static");
    expect(topology.edges.some((edge) => edge.sourceService === "gateway" && edge.targetService === "checkout-service")).toBe(true);
    expect(topology.edges.some((edge) => edge.sourceService === "payment-service" && edge.targetService === "postgres")).toBe(true);
  });

  it("computes upstream dependencies and downstream callers", () => {
    const topology = buildServiceTopology(chainEdges);

    expect(upstreamServicesOf(topology, "gateway")).toEqual(["checkout-service", "payment-service"]);
    expect(upstreamServicesOf(topology, "payment-service")).toEqual([]);
    expect(downstreamServicesOf(topology, "payment-service")).toEqual(["checkout-service", "gateway"]);
  });

  it("handles dependency cycles without infinite recursion", () => {
    const topology = buildServiceTopology([
      { sourceService: "a", targetService: "b" },
      { sourceService: "b", targetService: "c" },
      { sourceService: "c", targetService: "a" },
    ]);

    expect(upstreamServicesOf(topology, "a")).toEqual(["b", "c"]);
    expect(downstreamServicesOf(topology, "b")).toEqual(["a", "c"]);

    const weights = computeServiceRootCauseWeights(topology, new Map([["a", 3], ["b", 4], ["c", 5]]));
    expect([...weights.keys()].sort()).toEqual(["a", "b", "c"]);
    expect(rankRootCauseServices(topology, new Map([["a", 3], ["b", 4], ["c", 5]]))).toHaveLength(3);
  });

  it("ranks upstream faulting services above downstream callers", () => {
    const topology = buildServiceTopology(chainEdges);
    const signals = new Map([
      ["gateway", 8],
      ["checkout-service", 5],
      ["payment-service", 6],
    ]);

    const weights = computeServiceRootCauseWeights(topology, signals);
    expect(weights.get("payment-service")).toBe(1);
    // gateway and checkout-service both call an anomalous dependency (payment-service)
    expect(weights.get("checkout-service")).toBeLessThan(weights.get("payment-service")!);
    expect(weights.get("gateway")).toBeLessThan(weights.get("payment-service")!);

    const ranking = rankRootCauseServices(topology, signals);
    expect(ranking[0]?.service).toBe("payment-service");
    expect(ranking[0]?.upstream).toEqual([]);
    expect(ranking[0]?.downstream).toEqual(["checkout-service", "gateway"]);
  });

  it("puts the root-cause service order and rule into the compact prompt block", () => {
    const topology = buildServiceTopology(chainEdges);
    const ranking = rankRootCauseServices(
      topology,
      new Map([
        ["checkout-service", 5],
        ["payment-service", 6],
      ]),
    );
    const block = formatTopologyPromptBlock(topology, ranking);

    expect(block).toContain("gateway -> checkout-service");
    expect(block).toContain("checkout-service -> payment-service");
    expect(block).toContain("Evidence-weighted root-cause service order");
    expect(block.indexOf("payment-service (1.00)")).toBeLessThan(block.indexOf("checkout-service (0.25)"));
    expect(block).toContain("Downstream callers");
  });
});
