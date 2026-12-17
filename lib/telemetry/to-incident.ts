import { parseLokiQueryRangeResponse } from "@/lib/telemetry/loki-parser";
import { buildServiceDependencies, parseOtelTraceExport } from "@/lib/telemetry/otel-parser";
import { parsePrometheusQueryResponse } from "@/lib/telemetry/prometheus-parser";
import { inferLogLevel, normalizeLogLevel } from "@/lib/telemetry/parse-utils";
import type {
  MetricSeries,
  ServiceDependencyEdge,
  TelemetryLogRecord,
  TraceSpanRecord,
} from "@/lib/telemetry/types";
import type { Incident, LogEvent, MetricEvent, Severity } from "@/lib/types";

/**
 * Adapts telemetry exports (normalized `data/fault-telemetry/<incidentId>.json`
 * bundles, raw OTel/Prometheus/Loki payloads, or a mix of both) into the
 * `incident`, `logEvents`, and `metricEvents` shapes that `runInvestigation`
 * expects. Cross-service dependency edges from `otel-parser.ts` are preserved
 * alongside the incident so callers can show upstream/downstream links.
 */
export interface IncidentTelemetryBundle {
  incident: Incident;
  logEvents: LogEvent[];
  metricEvents: MetricEvent[];
  dependencies: ServiceDependencyEdge[];
  spans: TraceSpanRecord[];
}

export interface ToIncidentOptions {
  incidentId?: string;
  title?: string;
  severity?: Severity;
  resolvedAt?: string | null;
}

const SEVERITIES: readonly Severity[] = ["sev1", "sev2", "sev3", "sev4"];

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readNonNegativeNumber(value: unknown, fallback: number): number | null {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function readAttributes(value: unknown): Record<string, string | number | boolean> {
  const attributes: Record<string, string | number | boolean> = {};
  const record = asRecord(value);
  if (!record) return attributes;
  for (const [key, raw] of Object.entries(record)) {
    if (typeof raw === "string" || typeof raw === "boolean") attributes[key] = raw;
    else if (typeof raw === "number" && Number.isFinite(raw)) attributes[key] = raw;
  }
  return attributes;
}

function normalizeSpanRecords(input: unknown): TraceSpanRecord[] {
  if (!Array.isArray(input)) return [];
  const spans: TraceSpanRecord[] = [];
  for (const item of input) {
    const span = asRecord(item);
    if (!span) continue;
    const traceId = readNonEmptyString(span["traceId"]);
    const spanId = readNonEmptyString(span["spanId"]);
    const service = readNonEmptyString(span["service"]);
    if (!traceId || !spanId || !service) continue;
    const rawStatus = span["status"];
    const status = rawStatus === "ok" || rawStatus === "error" ? rawStatus : "unset";
    const duration = typeof span["durationMs"] === "number" && Number.isFinite(span["durationMs"])
      ? Math.max(0, span["durationMs"])
      : 0;
    spans.push({
      traceId,
      spanId,
      parentSpanId: readNonEmptyString(span["parentSpanId"]) ?? null,
      service,
      name: readNonEmptyString(span["name"]) ?? "unknown",
      startTime: readNonEmptyString(span["startTime"]) ?? "",
      endTime: readNonEmptyString(span["endTime"]) ?? "",
      durationMs: duration,
      status,
      errorMessage: readNonEmptyString(span["errorMessage"]) ?? null,
      attributes: readAttributes(span["attributes"]),
    });
  }
  return spans;
}

function normalizeLogRecords(input: unknown): TelemetryLogRecord[] {
  if (!Array.isArray(input)) return [];
  const logs: TelemetryLogRecord[] = [];
  for (const item of input) {
    const log = asRecord(item);
    if (!log) continue;
    const timestamp = readNonEmptyString(log["timestamp"]);
    const service = readNonEmptyString(log["service"]);
    const message = readNonEmptyString(log["message"]);
    if (!timestamp || !service || !message) continue;
    logs.push({
      id: readNonEmptyString(log["id"]) ?? `log-${logs.length + 1}`,
      timestamp,
      service,
      level: normalizeLogLevel(log["level"]) ?? inferLogLevel(message),
      message,
      traceId: readNonEmptyString(log["traceId"]) ?? null,
      spanId: readNonEmptyString(log["spanId"]) ?? null,
      attributes: readAttributes(log["attributes"]),
    });
  }
  return logs;
}

function normalizeMetricSeries(input: unknown): MetricSeries[] {
  if (!Array.isArray(input)) return [];
  const seriesList: MetricSeries[] = [];
  for (const item of input) {
    const series = asRecord(item);
    if (!series) continue;
    const name = readNonEmptyString(series["name"]);
    const service = readNonEmptyString(series["service"]);
    if (!name || !service || !Array.isArray(series["points"])) continue;
    const labels: Record<string, string> = {};
    const rawLabels = asRecord(series["labels"]);
    if (rawLabels) {
      for (const [key, value] of Object.entries(rawLabels)) {
        if (typeof value === "string") labels[key] = value;
      }
    }
    const points: MetricSeries["points"] = [];
    for (const pointValue of series["points"]) {
      const point = asRecord(pointValue);
      const timestamp = readNonEmptyString(point?.["timestamp"]);
      const value = point?.["value"];
      if (!timestamp || typeof value !== "number" || !Number.isFinite(value)) continue;
      points.push({ timestamp, value });
    }
    if (points.length === 0) continue;
    seriesList.push({ name, service, labels, points });
  }
  return seriesList;
}

function normalizeDependencyEdges(input: unknown): ServiceDependencyEdge[] {
  if (!Array.isArray(input)) return [];
  const byKey = new Map<string, ServiceDependencyEdge>();
  for (const item of input) {
    const edge = asRecord(item);
    if (!edge) continue;
    const sourceService = readNonEmptyString(edge["sourceService"]);
    const targetService = readNonEmptyString(edge["targetService"]);
    // Self-edges and edges with a missing side cannot describe a cross-service call.
    if (!sourceService || !targetService || sourceService === targetService) continue;
    const callCount = readNonNegativeNumber(edge["callCount"], 1);
    const errorCount = readNonNegativeNumber(edge["errorCount"], 0);
    if (callCount === null || errorCount === null) continue;
    const key = `${sourceService}\u0000${targetService}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.callCount += callCount;
      existing.errorCount += errorCount;
    } else {
      byKey.set(key, { sourceService, targetService, callCount, errorCount });
    }
  }
  return [...byKey.values()].sort(
    (a, b) => a.sourceService.localeCompare(b.sourceService) || a.targetService.localeCompare(b.targetService),
  );
}

function mergeDependencies(
  provided: ServiceDependencyEdge[],
  derived: ServiceDependencyEdge[],
): ServiceDependencyEdge[] {
  const byKey = new Map<string, ServiceDependencyEdge>();
  for (const edge of provided) {
    byKey.set(`${edge.sourceService}\u0000${edge.targetService}`, { ...edge });
  }
  for (const edge of derived) {
    const key = `${edge.sourceService}\u0000${edge.targetService}`;
    // Explicit edges win; derived edges fill in anything the export omitted.
    if (!byKey.has(key)) byKey.set(key, { ...edge });
  }
  return [...byKey.values()].sort(
    (a, b) => a.sourceService.localeCompare(b.sourceService) || a.targetService.localeCompare(b.targetService),
  );
}

type RawQueryKind = "prometheus" | "loki";

function classifyRawQueryPayload(record: Record<string, unknown>): RawQueryKind | null {
  const data = asRecord(record["data"]);
  if (!data) return null;
  const result = data["result"];
  if (!Array.isArray(result)) return null;
  if (data["resultType"] === "streams") return "loki";
  if (result.some((item) => asRecord(item)?.["stream"] !== undefined)) return "loki";
  return "prometheus";
}

function pushAll(target: unknown[], value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) pushAll(target, item);
  } else if (value !== undefined && value !== null) {
    target.push(value);
  }
}

function collectInputs(
  input: unknown,
  acc: {
    rawOtel: unknown[];
    rawPrometheus: unknown[];
    rawLoki: unknown[];
    spans: TraceSpanRecord[];
    logs: TelemetryLogRecord[];
    metrics: MetricSeries[];
    providedDependencies: unknown[];
  },
): void {
  if (Array.isArray(input)) {
    for (const item of input) collectInputs(item, acc);
    return;
  }
  const record = asRecord(input);
  if (!record) return;

  // Normalized bundles (e.g. data/fault-telemetry/<incidentId>.json).
  acc.spans.push(...normalizeSpanRecords(record["traces"]));
  acc.logs.push(...normalizeLogRecords(record["logs"]));
  acc.metrics.push(...normalizeMetricSeries(record["metrics"]));
  if (Array.isArray(record["dependencies"])) acc.providedDependencies.push(...record["dependencies"]);

  // Raw OTel: direct trace export or wrapped beside other telemetry.
  if (Array.isArray(record["resourceSpans"])) acc.rawOtel.push(record);
  pushAll(acc.rawOtel, record["otel"]);
  pushAll(acc.rawOtel, record["traceExport"]);

  // Raw Prometheus/Loki: wrapped beside other telemetry, or a direct query response.
  pushAll(acc.rawPrometheus, record["prometheus"]);
  pushAll(acc.rawPrometheus, record["metricExport"]);
  pushAll(acc.rawLoki, record["loki"]);
  pushAll(acc.rawLoki, record["logExport"]);

  const queryKind = classifyRawQueryPayload(record);
  if (queryKind === "prometheus") acc.rawPrometheus.push(record);
  else if (queryKind === "loki") acc.rawLoki.push(record);

  // Per-service `/__telemetry` exports: [{service, traceExport, metricExport, logExport}].
  if (Array.isArray(record["serviceTelemetry"])) {
    for (const serviceExport of record["serviceTelemetry"]) collectInputs(serviceExport, acc);
  }
}

function resolveSeverity(value: unknown): Severity {
  return typeof value === "string" && (SEVERITIES as readonly string[]).includes(value)
    ? (value as Severity)
    : "sev2";
}

function earliestTimestamp(candidates: Array<string | undefined>): string | undefined {
  let earliest: string | undefined;
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (!earliest || candidate < earliest) earliest = candidate;
  }
  return earliest;
}

/**
 * Converts telemetry input into `runInvestigation` inputs. Accepts:
 * - normalized fault telemetry files (`traces`, `logs`, `metrics`, `dependencies`)
 * - raw OTLP trace exports (`resourceSpans`)
 * - raw Prometheus (`status` + `data.result` vector/matrix) and Loki
 *   (`status` + `data.result` streams) query responses
 * - a wrapper `{ otel, prometheus, loki }` (values may be arrays), or
 *   `{ traceExport, metricExport, logExport }` / `{ serviceTelemetry: [...] }`
 *
 * Malformed entries, edges, and payloads are skipped instead of throwing.
 */
export function toIncidentTelemetry(input: unknown, options: ToIncidentOptions = {}): IncidentTelemetryBundle {
  const acc = {
    rawOtel: [] as unknown[],
    rawPrometheus: [] as unknown[],
    rawLoki: [] as unknown[],
    spans: [] as TraceSpanRecord[],
    logs: [] as TelemetryLogRecord[],
    metrics: [] as MetricSeries[],
    providedDependencies: [] as unknown[],
  };
  collectInputs(input, acc);
  const root = asRecord(input) ?? {};

  const spansById = new Map<string, TraceSpanRecord>();
  for (const span of acc.spans) spansById.set(span.spanId, span);

  for (const payload of acc.rawOtel) {
    const parsed = parseOtelTraceExport(payload);
    for (const span of parsed.spans) spansById.set(span.spanId, span);
    acc.logs.push(...parsed.logs);
  }
  for (const payload of acc.rawPrometheus) {
    acc.metrics.push(...parsePrometheusQueryResponse(payload));
  }
  for (const payload of acc.rawLoki) {
    acc.logs.push(...parseLokiQueryRangeResponse(payload));
  }

  const spans = [...spansById.values()].sort(
    (a, b) =>
      a.traceId.localeCompare(b.traceId) ||
      a.spanId.localeCompare(b.spanId) ||
      a.startTime.localeCompare(b.startTime),
  );

  const incidentId =
    readNonEmptyString(options.incidentId) ??
    readNonEmptyString(root["incidentId"]) ??
    readNonEmptyString(root["incident_id"]) ??
    "INC-TELEMETRY";

  const fault = readOptionalString(root["fault"]);
  const targetService = readOptionalString(root["targetService"]);
  const defaultTitle =
    fault && targetService
      ? `Fault telemetry: ${fault} on ${targetService}`
      : fault
        ? `Fault telemetry: ${fault}`
        : `Telemetry investigation ${incidentId}`;
  const title = readNonEmptyString(options.title) ?? readNonEmptyString(root["title"]) ?? defaultTitle;

  const logs = acc.logs
    .slice()
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));
  const logEvents: LogEvent[] = logs.map((log, index) => ({
    id: `${incidentId}-LOG-${index + 1}`,
    incidentId,
    timestamp: log.timestamp,
    service: log.service,
    level: log.level,
    template: log.message,
    count: 1,
  }));

  const metricEvents: MetricEvent[] = [];
  const sortedSeries = acc.metrics
    .slice()
    .sort((a, b) => a.service.localeCompare(b.service) || a.name.localeCompare(b.name));
  for (const series of sortedSeries) {
    for (const point of series.points) {
      if (!Number.isFinite(point.value)) continue;
      metricEvents.push({
        id: `${incidentId}-METRIC-${metricEvents.length + 1}`,
        incidentId,
        timestamp: point.timestamp,
        service: series.service,
        metric: series.name,
        value: point.value,
      });
    }
  }
  metricEvents.sort(
    (a, b) =>
      a.timestamp.localeCompare(b.timestamp) ||
      a.service.localeCompare(b.service) ||
      a.metric.localeCompare(b.metric) ||
      a.value - b.value,
  );

  const providedDependencies = normalizeDependencyEdges(acc.providedDependencies);
  const derivedDependencies = buildServiceDependencies(spans);
  const dependencies = mergeDependencies(providedDependencies, derivedDependencies);

  const affectedServices = new Set<string>();
  for (const span of spans) affectedServices.add(span.service);
  for (const log of logs) affectedServices.add(log.service);
  for (const series of sortedSeries) affectedServices.add(series.service);
  for (const edge of dependencies) {
    affectedServices.add(edge.sourceService);
    affectedServices.add(edge.targetService);
  }

  const startedAt =
    readNonEmptyString(root["startedAt"]) ??
    earliestTimestamp([
      ...spans.map((span) => span.startTime || undefined),
      ...logs.map((log) => log.timestamp),
      ...metricEvents.map((event) => event.timestamp),
    ]) ??
    new Date().toISOString();
  const resolvedAt =
    options.resolvedAt !== undefined
      ? options.resolvedAt
      : (readNonEmptyString(root["resolvedAt"]) ?? null);

  const incident: Incident = {
    id: incidentId,
    title,
    severity: options.severity ?? resolveSeverity(root["severity"]),
    status: resolvedAt ? "resolved" : "open",
    startedAt,
    resolvedAt,
    rootCauseTruth: null,
    affectedServices: [...affectedServices].sort(),
    ownerId: null,
  };

  return {
    incident,
    logEvents,
    metricEvents,
    dependencies,
    spans,
  };
}
