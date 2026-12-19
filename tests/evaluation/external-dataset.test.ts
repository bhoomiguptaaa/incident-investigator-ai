import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { loadExternalDataset, parseCsv } from "@/lib/evaluation/external-dataset";

const SAMPLE_DIR = path.resolve(import.meta.dirname, "..", "..", "data", "external", "sample");

describe("parseCsv", () => {
  it("parses quoted fields, escaped quotes, and reports malformed rows", () => {
    const result = parseCsv(
      [
        'timestamp,service,level,message',
        '2026-02-01T10:00:00Z,postgres,warn,"pool limit, 90%"',
        '2026-02-01T10:01:00Z,postgres,error,"quoted ""value"""',
        "broken,row",
      ].join("\n"),
    );
    expect(result.headers).toEqual(["timestamp", "service", "level", "message"]);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]?.message).toBe("pool limit, 90%");
    expect(result.rows[1]?.message).toBe('quoted "value"');
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/Row 4/);
  });

  it("returns empty result for blank input", () => {
    expect(parseCsv("  \n")).toEqual({ headers: [], rows: [], errors: [] });
  });
});

describe("loadExternalDataset", () => {
  it("loads the committed sample format fixture (CSV folder + JSON bundle)", () => {
    const { manifests, errors } = loadExternalDataset(SAMPLE_DIR);
    expect(errors).toEqual([]);
    expect(manifests.map((m) => m.incident.id).sort()).toEqual(["EXT-SAMPLE-001", "EXT-SAMPLE-002"]);

    const csvIncident = manifests.find((m) => m.incident.id === "EXT-SAMPLE-001")!;
    expect(csvIncident.manifest.fault).toBe("db_connection_pool_exhaustion");
    expect(csvIncident.manifest.rootService).toBe("postgres");
    expect(csvIncident.logEvents).toHaveLength(5);
    expect(csvIncident.metricEvents).toHaveLength(6);
    expect(csvIncident.logEvents[0]?.level).toBe("warn");
    expect(csvIncident.metricEvents[0]?.metric).toBe("active_connections");
    expect(csvIncident.manifest.expectedEvidence).toEqual(["connection_timeout", "db_pool_at_limit"]);

    const jsonIncident = manifests.find((m) => m.incident.id === "EXT-SAMPLE-002")!;
    expect(jsonIncident.manifest.fault).toBe("redis_unavailable");
    expect(jsonIncident.logEvents).toHaveLength(3);
    expect(jsonIncident.metricEvents).toHaveLength(6);
  });

  it("accepts column aliases and skips malformed rows and invalid events with errors", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "external-dataset-test-"));
    const incidentDir = path.join(dir, "alias-incident");
    mkdirSync(incidentDir, { recursive: true });
    writeFileSync(
      path.join(incidentDir, "metadata.json"),
      JSON.stringify({ incident_id: "EXT-ALIAS-1", root_cause: "cpu_spike", root_service: "api" }),
    );
    writeFileSync(
      path.join(incidentDir, "logs.csv"),
      [
        "time,component,severity,template",
        "2026-02-01T10:00:00Z,api,error,cpu high",
        "not-a-time,api,error,bad timestamp",
        "2026-02-01T10:01:00Z,api,error",
      ].join("\n"),
    );
    writeFileSync(
      path.join(incidentDir, "metrics.csv"),
      ["datetime,cmdb_id,metric_name,val", "2026-02-01T10:00:00Z,api,cpu_usage,97", "2026-02-01T10:01:00Z,api,cpu_usage,oops"].join("\n"),
    );

    const { manifests, errors } = loadExternalDataset(dir);
    expect(manifests).toHaveLength(1);
    const manifest = manifests[0]!;
    expect(manifest.incident.id).toBe("EXT-ALIAS-1");
    expect(manifest.manifest.fault).toBe("cpu_spike");
    expect(manifest.manifest.rootService).toBe("api");
    expect(manifest.logEvents).toHaveLength(1);
    expect(manifest.metricEvents).toHaveLength(1);
    expect(errors.length).toBeGreaterThanOrEqual(3);
    expect(errors.some((e) => /missing or invalid timestamp/.test(e))).toBe(true);
    expect(errors.some((e) => /invalid value/.test(e))).toBe(true);
    expect(errors.some((e) => /expected 4 columns/.test(e))).toBe(true);
  });

  it("skips incidents missing a fault label or all valid events", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "external-dataset-test-"));
    const missingLabel = path.join(dir, "no-label");
    mkdirSync(missingLabel, { recursive: true });
    writeFileSync(path.join(missingLabel, "logs.csv"), "timestamp,service,level,message\n2026-02-01T10:00:00Z,api,error,boom\n");

    const emptyEvents = path.join(dir, "no-events");
    mkdirSync(emptyEvents, { recursive: true });
    writeFileSync(path.join(emptyEvents, "metadata.json"), JSON.stringify({ incidentId: "EXT-NO-EVENTS", fault: "cpu_spike" }));

    const { manifests, errors } = loadExternalDataset(dir);
    expect(manifests).toHaveLength(0);
    expect(errors.some((e) => /without a fault\/root cause label/.test(e))).toBe(true);
    expect(errors.some((e) => /no valid events/.test(e))).toBe(true);
  });

  it("returns empty results for a missing directory", () => {
    expect(loadExternalDataset("/nonexistent/external/dataset/dir")).toEqual({ manifests: [], errors: [] });
  });
});
