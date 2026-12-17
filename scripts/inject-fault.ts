/**
 * Injects a realistic fault into the local docker-compose stack and emits
 * normalized incident telemetry.
 *
 * It sets a fault on one simulator service (POST /__fault), sends a burst of
 * requests through the gateway, resets the fault, then collects each service's
 * /__telemetry export and normalizes it with the parsers in lib/telemetry.
 * The result is written to data/fault-telemetry/<incidentId>.json.
 *
 * Run with: npm run fault:inject -- --fault http_500_burst
 *
 * The stack must already be running (`docker compose up -d`); this script
 * never starts or stops containers.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseLokiQueryRangeResponse } from "@/lib/telemetry/loki-parser";
import { buildServiceDependencies, parseOtelTraceExport } from "@/lib/telemetry/otel-parser";
import { parsePrometheusQueryResponse } from "@/lib/telemetry/prometheus-parser";
import type {
  MetricSeries,
  ServiceDependencyEdge,
  TelemetryLogRecord,
  TraceSpanRecord,
} from "@/lib/telemetry/types";
import type { FaultMode } from "@/simulator/services/fault-server";

export const SIM_SERVICES = ["gateway", "checkout-service", "payment-service", "inventory-service"] as const;
export type SimServiceName = (typeof SIM_SERVICES)[number];

const DEFAULT_SERVICE_URLS: Record<SimServiceName, string> = {
  gateway: "http://127.0.0.1:8081",
  "checkout-service": "http://127.0.0.1:8082",
  "payment-service": "http://127.0.0.1:8083",
  "inventory-service": "http://127.0.0.1:8084",
};

export interface FaultPreset {
  mode: FaultMode;
  defaultService: SimServiceName;
  errorRate: number;
  latencyMs: number;
}

export const FAULT_PRESETS = {
  http_500_burst: {
    mode: "http_500",
    defaultService: "payment-service",
    errorRate: 1,
    latencyMs: 0,
  },
  latency_spike: {
    mode: "latency",
    defaultService: "checkout-service",
    errorRate: 0,
    latencyMs: 2500,
  },
  db_connection_exhaustion: {
    mode: "db_exhaustion",
    defaultService: "payment-service",
    errorRate: 1,
    latencyMs: 0,
  },
} as const satisfies Record<string, FaultPreset>;

export type FaultPresetName = keyof typeof FAULT_PRESETS;

const FAULT_ALIASES: Record<string, FaultPresetName> = {
  http_500_burst: "http_500_burst",
  http_500: "http_500_burst",
  latency_spike: "latency_spike",
  latency: "latency_spike",
  db_connection_exhaustion: "db_connection_exhaustion",
  db_exhaustion: "db_connection_exhaustion",
};

export interface InjectFaultOptions {
  fault: FaultPresetName;
  service: SimServiceName;
  incidentId: string;
  requests: number;
  delayMs: number;
  latencyMs: number;
  requestTimeoutMs: number;
  gatewayUrl: string;
  serviceUrls: Record<SimServiceName, string>;
  outputDir: string;
}

function readFlag(argv: string[], name: string): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === name) return argv[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

function parseNonNegativeInt(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = parseNonNegativeInt(value, fallback);
  return parsed > 0 ? parsed : fallback;
}

function isSimService(value: string): value is SimServiceName {
  return (SIM_SERVICES as readonly string[]).includes(value);
}

function defaultIncidentId(now: Date = new Date()): string {
  return `INC-FAULT-${now.toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-")}`;
}

export function parseInjectFaultArgs(argv: string[] = process.argv.slice(2)): InjectFaultOptions {
  const rawFault = readFlag(argv, "--fault") ?? "http_500_burst";
  const fault = FAULT_ALIASES[rawFault];
  if (!fault) {
    throw new Error(
      `Unknown --fault "${rawFault}". Valid values: ${Object.keys(FAULT_PRESETS).join(", ")}`,
    );
  }

  const preset = FAULT_PRESETS[fault];
  const requestedService = readFlag(argv, "--service") ?? preset.defaultService;
  if (!isSimService(requestedService)) {
    throw new Error(`Unknown --service "${requestedService}". Valid values: ${SIM_SERVICES.join(", ")}`);
  }

  const serviceUrls: Record<SimServiceName, string> = {
    gateway: process.env.SIM_GATEWAY_URL ?? DEFAULT_SERVICE_URLS.gateway,
    "checkout-service": process.env.SIM_CHECKOUT_SERVICE_URL ?? DEFAULT_SERVICE_URLS["checkout-service"],
    "payment-service": process.env.SIM_PAYMENT_SERVICE_URL ?? DEFAULT_SERVICE_URLS["payment-service"],
    "inventory-service": process.env.SIM_INVENTORY_SERVICE_URL ?? DEFAULT_SERVICE_URLS["inventory-service"],
  };
  const gatewayUrl = (readFlag(argv, "--gateway-url") ?? serviceUrls.gateway).replace(/\/$/, "");
  serviceUrls.gateway = gatewayUrl;

  return {
    fault,
    service: requestedService,
    incidentId: readFlag(argv, "--incident") ?? defaultIncidentId(),
    requests: parsePositiveInt(readFlag(argv, "--requests"), 20),
    delayMs: parseNonNegativeInt(readFlag(argv, "--delay-ms"), 150),
    latencyMs: parseNonNegativeInt(readFlag(argv, "--latency-ms"), preset.latencyMs),
    requestTimeoutMs: parsePositiveInt(readFlag(argv, "--timeout-ms"), 10_000),
    gatewayUrl,
    serviceUrls,
    outputDir: readFlag(argv, "--out-dir") ?? path.resolve(import.meta.dirname, "..", "data", "fault-telemetry"),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    // Keep the plain-text body.
  }
  return { status: response.status, body };
}

async function waitForHealthy(baseUrl: string, timeoutMs: number): Promise<void> {
  try {
    const response = await requestJson(`${baseUrl}/health`, { method: "GET" }, timeoutMs);
    if (response.status === 200) return;
  } catch {
    // Fall through to the friendly error below.
  }
  throw new Error(`Cannot reach ${baseUrl}. Start the local stack with "docker compose up -d" first.`);
}

async function setFault(
  baseUrl: string,
  config: { mode: FaultMode; latencyMs: number; errorRate: number },
  timeoutMs: number,
): Promise<void> {
  const response = await requestJson(
    `${baseUrl}/__fault`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(config),
    },
    timeoutMs,
  );
  if (response.status !== 200) {
    throw new Error(`Failed to activate fault at ${baseUrl}: HTTP ${response.status}`);
  }
}

async function resetFault(baseUrl: string, timeoutMs: number): Promise<void> {
  try {
    await requestJson(`${baseUrl}/__fault`, { method: "DELETE" }, timeoutMs);
  } catch (error) {
    console.warn(
      `[inject-fault] Could not reset the fault at ${baseUrl}; restart the stack if it stays faulty.`,
      error instanceof Error ? error.message : error,
    );
  }
}

export interface TrafficSummary {
  sent: number;
  failures: number;
  statusCounts: Record<string, number>;
  latencyMs: number[];
}

async function driveTraffic(
  gatewayUrl: string,
  requests: number,
  delayMs: number,
  timeoutMs: number,
): Promise<TrafficSummary> {
  const paths = ["/api/checkout", "/api/inventory"] as const;
  const statusCounts: Record<string, number> = {};
  const latencyMs: number[] = [];
  let failures = 0;

  for (let i = 0; i < requests; i += 1) {
    const target = `${gatewayUrl}${paths[i % paths.length]}`;
    const startedAt = Date.now();
    try {
      const response = await fetch(target, { signal: AbortSignal.timeout(timeoutMs) });
      await response.text();
      const key = String(response.status);
      statusCounts[key] = (statusCounts[key] ?? 0) + 1;
    } catch {
      failures += 1;
    }
    latencyMs.push(Date.now() - startedAt);
    if (delayMs > 0 && i < requests - 1) await sleep(delayMs);
  }

  return { sent: requests, failures, statusCounts, latencyMs };
}

interface ServiceTelemetryPayload {
  service: SimServiceName;
  traceExport: unknown;
  metricExport: unknown;
  logExport: unknown;
}

async function collectTelemetry(
  service: SimServiceName,
  baseUrl: string,
  timeoutMs: number,
): Promise<ServiceTelemetryPayload | null> {
  try {
    const response = await requestJson(`${baseUrl}/__telemetry`, { method: "GET" }, timeoutMs);
    if (response.status !== 200) return null;
    const body = asRecord(response.body);
    return {
      service,
      traceExport: body?.["traceExport"],
      metricExport: body?.["metricExport"],
      logExport: body?.["logExport"],
    };
  } catch {
    return null;
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)]!;
}

export interface NormalizedFaultTelemetry {
  incidentId: string;
  fault: FaultPresetName;
  faultMode: FaultMode;
  targetService: SimServiceName;
  startedAt: string;
  completedAt: string;
  requestSummary: {
    sent: number;
    failures: number;
    statusCounts: Record<string, number>;
    latencyP50Ms: number;
    latencyP95Ms: number;
  };
  traces: TraceSpanRecord[];
  logs: TelemetryLogRecord[];
  metrics: MetricSeries[];
  dependencies: ServiceDependencyEdge[];
}

export function normalizeFaultTelemetry(params: {
  incidentId: string;
  fault: FaultPresetName;
  faultMode: FaultMode;
  targetService: SimServiceName;
  startedAt: string;
  completedAt: string;
  traffic: TrafficSummary;
  serviceTelemetry: ServiceTelemetryPayload[];
}): NormalizedFaultTelemetry {
  const spansBySpanId = new Map<string, TraceSpanRecord>();
  const logsById = new Map<string, TelemetryLogRecord>();
  const metrics: MetricSeries[] = [];

  for (const payload of params.serviceTelemetry) {
    const otel = parseOtelTraceExport(payload.traceExport);
    for (const span of otel.spans) spansBySpanId.set(span.spanId, span);

    for (const log of parseLokiQueryRangeResponse(payload.logExport)) {
      logsById.set(`${payload.service}:${log.id}`, { ...log, id: `${payload.service}:${log.id}` });
    }

    metrics.push(...parsePrometheusQueryResponse(payload.metricExport));
  }

  const latencies = [...params.traffic.latencyMs].sort((a, b) => a - b);
  const spans = [...spansBySpanId.values()];

  return {
    incidentId: params.incidentId,
    fault: params.fault,
    faultMode: params.faultMode,
    targetService: params.targetService,
    startedAt: params.startedAt,
    completedAt: params.completedAt,
    requestSummary: {
      sent: params.traffic.sent,
      failures: params.traffic.failures,
      statusCounts: params.traffic.statusCounts,
      latencyP50Ms: percentile(latencies, 50),
      latencyP95Ms: percentile(latencies, 95),
    },
    traces: spans.sort((a, b) => a.startTime.localeCompare(b.startTime)),
    logs: [...logsById.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
    metrics: metrics.sort((a, b) => a.service.localeCompare(b.service) || a.name.localeCompare(b.name)),
    // Built after merging every service's spans, since each parent/child pair
    // usually comes from two different /__telemetry exports.
    dependencies: buildServiceDependencies(spans),
  };
}

function printHelp(): void {
  console.log(`Usage: npm run fault:inject -- [options]

Options:
  --fault <name>       http_500_burst | latency_spike | db_connection_exhaustion
                       (default: http_500_burst)
  --service <name>     Service to break: gateway, checkout-service,
                       payment-service, inventory-service
  --incident <id>      Incident id to label the telemetry (default: INC-FAULT-<timestamp>)
  --requests <n>       Requests to send through the gateway (default: 20)
  --delay-ms <ms>      Delay between requests (default: 150)
  --latency-ms <ms>    Added latency for latency_spike (default: 2500)
  --timeout-ms <ms>    Per-request timeout (default: 10000)
  --gateway-url <url>  Gateway base URL (default: http://127.0.0.1:8081)
  --out-dir <path>     Output directory (default: data/fault-telemetry)

The stack must already be running (docker compose up -d).`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    printHelp();
    return;
  }

  const options = parseInjectFaultArgs(argv);
  const preset = FAULT_PRESETS[options.fault];
  const targetUrl = options.serviceUrls[options.service];

  console.log(
    `[inject-fault] fault=${options.fault} mode=${preset.mode} service=${options.service} incident=${options.incidentId}`,
  );

  await waitForHealthy(targetUrl, options.requestTimeoutMs);
  await waitForHealthy(options.gatewayUrl, options.requestTimeoutMs);

  // Resetting every service first clears the telemetry each one collected
  // during an earlier run, so this incident's export covers only this burst.
  for (const service of SIM_SERVICES) {
    await setFault(
      options.serviceUrls[service],
      { mode: "none", latencyMs: 0, errorRate: 1 },
      options.requestTimeoutMs,
    );
  }

  const startedAt = new Date().toISOString();
  await setFault(
    targetUrl,
    { mode: preset.mode, latencyMs: options.latencyMs, errorRate: preset.errorRate },
    options.requestTimeoutMs,
  );
  console.log(`[inject-fault] active fault on ${options.service}: ${preset.mode}`);

  let traffic: TrafficSummary;
  try {
    traffic = await driveTraffic(
      options.gatewayUrl,
      options.requests,
      options.delayMs,
      options.requestTimeoutMs,
    );
  } finally {
    await resetFault(targetUrl, options.requestTimeoutMs);
  }

  const completedAt = new Date().toISOString();
  const serviceTelemetry: ServiceTelemetryPayload[] = [];
  for (const service of SIM_SERVICES) {
    const payload = await collectTelemetry(service, options.serviceUrls[service], options.requestTimeoutMs);
    if (payload) serviceTelemetry.push(payload);
  }

  const normalized = normalizeFaultTelemetry({
    incidentId: options.incidentId,
    fault: options.fault,
    faultMode: preset.mode,
    targetService: options.service,
    startedAt,
    completedAt,
    traffic,
    serviceTelemetry,
  });

  const outputPath = path.resolve(options.outputDir, `${options.incidentId}.json`);
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, JSON.stringify(normalized, null, 2) + "\n");

  console.log(
    `[inject-fault] traffic: sent=${traffic.sent} failed=${traffic.failures} ` +
      `statuses=${JSON.stringify(traffic.statusCounts)} ` +
      `latency p50/p95=${normalized.requestSummary.latencyP50Ms}/${normalized.requestSummary.latencyP95Ms}ms`,
  );
  console.log(
    `[inject-fault] telemetry: spans=${normalized.traces.length} logs=${normalized.logs.length} ` +
      `metricSeries=${normalized.metrics.length} dependencyEdges=${normalized.dependencies.length}`,
  );
  console.log(`[inject-fault] normalized telemetry written to ${outputPath}`);
}

if (process.argv[1] === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error("[inject-fault] failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
