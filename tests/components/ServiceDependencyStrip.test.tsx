// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ServiceDependencyStrip } from "@/components/ServiceDependencyStrip";
import { loadIncidentManifests } from "@/lib/dataset/load-incident-manifests";
import { buildServiceTopology, resolveFaultingServices } from "@/lib/investigation/topology";
import { SERVICE_DEPENDENCIES } from "@/simulator/services/graph";

afterEach(cleanup);

describe("faulting service resolution", () => {
  it("marks redis as faulting for INC-02-0046 instead of inventory-service", () => {
    const manifest = loadIncidentManifests().find((item) => item.incident.id === "INC-02-0046");
    expect(manifest).toBeTruthy();
    const topology = buildServiceTopology(SERVICE_DEPENDENCIES);
    const faulting = resolveFaultingServices({
      incident: manifest!.incident,
      topology,
      ranking: [{ service: "inventory-service", score: 1, upstream: ["redis"], downstream: [], rank: 1 }],
    });
    expect(faulting).toEqual(["redis"]);
  });

  it("highlights redis as faulting (red) and inventory-service as affected (amber)", () => {
    render(
      <ServiceDependencyStrip
        edges={SERVICE_DEPENDENCIES}
        affectedServices={["inventory-service", "redis"]}
        faultingServices={["redis"]}
      />,
    );
    const redisChip = screen.getByText("redis");
    const inventoryChip = screen.getByText("inventory-service");
    expect(redisChip.className).toContain("border-red-500");
    expect(redisChip.getAttribute("title")).toMatch(/Faulting/);
    expect(inventoryChip.className).toContain("border-amber-500");
  });
});
