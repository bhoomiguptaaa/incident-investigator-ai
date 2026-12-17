import type { ServiceDependencyEdge, TelemetryLogRecord, TraceSpanRecord } from "@/lib/telemetry/types";
import {
  asArray,
  asRecord,
  nanosToEpochMs,
  otelAttributesToRecord,
  parseJsonInput,
  readString,
  type AttributeValue,
} from "@/lib/telemetry/parse-utils";

export interface OtelTraceParseResult {
  spans: TraceSpanRecord[];
  /** One error-level log record per failed span. */
  logs: TelemetryLogRecord[];
  dependencies: ServiceDependencyEdge[];
  /** Entries that were present but could not be normalized (missing ids/timestamps). */
  skipped: number;
}

function toServiceName(value: AttributeValue | undefined): string | undefined {
  if (value === undefined) return undefined;
  const text = String(value).trim();
  return text.length > 0 ? text : undefined;
}

function normalizeSpanStatus(span: Record<string, unknown>): {
  status: "unset" | "ok" | "error";
  message: string | null;
} {
  const status = asRecord(span["status"]);
  const code = status?.["code"];
  const message = readString(status?.["message"]) ?? null;

  if (typeof code === "number") {
    return { status: code === 2 ? "error" : code === 1 ? "ok" : "unset", message };
  }

  const text = readString(code)?.toUpperCase();
  if (text?.includes("ERROR")) return { status: "error", message };
  if (text?.includes("OK")) return { status: "ok", message };
  if (span["error"] === true) return { status: "error", message };
  return { status: "unset", message };
}

/**
 * Derives cross-service call edges from a set of spans. Pass spans from every
 * service: a parent/child pair normally lives in two separate exports.
 */
export function buildServiceDependencies(spans: TraceSpanRecord[]): ServiceDependencyEdge[] {
  const spansByTrace = new Map<string, Map<string, TraceSpanRecord>>();
  for (const span of spans) {
    const traceSpans = spansByTrace.get(span.traceId) ?? new Map<string, TraceSpanRecord>();
    traceSpans.set(span.spanId, span);
    spansByTrace.set(span.traceId, traceSpans);
  }

  const edges = new Map<string, ServiceDependencyEdge>();
  for (const span of spans) {
    if (!span.parentSpanId) continue;
    const parent = spansByTrace.get(span.traceId)?.get(span.parentSpanId);
    // A partial export may omit the parent span, and in-process parent/child
    // spans say nothing about a service dependency.
    if (!parent || parent.service === span.service) continue;

    const key = `${parent.service}\u0000${span.service}`;
    const edge = edges.get(key) ?? {
      sourceService: parent.service,
      targetService: span.service,
      callCount: 0,
      errorCount: 0,
    };
    edge.callCount += 1;
    if (span.status === "error") edge.errorCount += 1;
    edges.set(key, edge);
  }

  return [...edges.values()].sort(
    (a, b) => a.sourceService.localeCompare(b.sourceService) || a.targetService.localeCompare(b.targetService),
  );
}

/**
 * Converts an OpenTelemetry trace export (`{ resourceSpans: [...] }`, as JSON
 * text or an already-parsed object) into internal span records, error logs,
 * and cross-service dependency edges.
 */
export function parseOtelTraceExport(input: unknown): OtelTraceParseResult {
  const root = asRecord(parseJsonInput(input));
  const spans: TraceSpanRecord[] = [];
  let skipped = 0;

  for (const resourceSpanValue of asArray(root?.["resourceSpans"])) {
    const resourceSpan = asRecord(resourceSpanValue);
    if (!resourceSpan) {
      skipped += 1;
      continue;
    }

    const resource = asRecord(resourceSpan["resource"]);
    const resourceAttributes = otelAttributesToRecord(resource?.["attributes"]);
    const resourceService = toServiceName(resourceAttributes["service.name"]) ?? "unknown";

    const scopeSpans = asArray(resourceSpan["scopeSpans"] ?? resourceSpan["instrumentationLibrarySpans"]);
    for (const scopeSpanValue of scopeSpans) {
      const scopeSpan = asRecord(scopeSpanValue);
      if (!scopeSpan) {
        skipped += 1;
        continue;
      }

      for (const spanValue of asArray(scopeSpan["spans"])) {
        const span = asRecord(spanValue);
        if (!span) {
          skipped += 1;
          continue;
        }

        const traceId = readString(span["traceId"]);
        const spanId = readString(span["spanId"]);
        const startMs = nanosToEpochMs(span["startTimeUnixNano"] ?? span["startTimeUnixNanos"]);
        const endMs = nanosToEpochMs(span["endTimeUnixNano"] ?? span["endTimeUnixNanos"]);
        if (!traceId || !spanId || startMs === null) {
          skipped += 1;
          continue;
        }

        const attributes = otelAttributesToRecord(span["attributes"]);
        const service = toServiceName(attributes["service.name"]) ?? resourceService;
        const name = readString(span["name"]) ?? "unknown";
        const { status, message } = normalizeSpanStatus(span);
        const effectiveEndMs = endMs ?? startMs;

        spans.push({
          traceId,
          spanId,
          parentSpanId: readString(span["parentSpanId"]) ?? null,
          service,
          name,
          startTime: new Date(startMs).toISOString(),
          endTime: new Date(effectiveEndMs).toISOString(),
          durationMs: Math.max(0, Math.round((effectiveEndMs - startMs) * 1000) / 1000),
          status,
          errorMessage: status === "error" ? (message ?? `${name} failed`) : null,
          attributes,
        });
      }
    }
  }

  const logs = spans
    .filter((span) => span.status === "error")
    .map<TelemetryLogRecord>((span) => ({
      id: `otel-${span.spanId}`,
      timestamp: span.startTime,
      service: span.service,
      level: "error",
      message: span.errorMessage ?? `${span.name} failed`,
      traceId: span.traceId,
      spanId: span.spanId,
      attributes: { ...span.attributes, "span.name": span.name, "span.duration_ms": span.durationMs },
    }))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));

  return { spans, logs, dependencies: buildServiceDependencies(spans), skipped };
}
