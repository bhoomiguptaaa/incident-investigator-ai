import type { LogLevel } from "@/lib/types";

/**
 * Internal, vendor-neutral telemetry records. The parsers under
 * lib/telemetry translate raw OpenTelemetry / Prometheus / Loki JSON into
 * these shapes so the rest of the app never depends on a specific backend.
 */
export interface TraceSpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  service: string;
  name: string;
  startTime: string;
  endTime: string;
  durationMs: number;
  status: "unset" | "ok" | "error";
  errorMessage: string | null;
  attributes: Record<string, string | number | boolean>;
}

export interface TelemetryLogRecord {
  id: string;
  timestamp: string;
  service: string;
  level: LogLevel;
  message: string;
  traceId: string | null;
  spanId: string | null;
  attributes: Record<string, string | number | boolean>;
}

export interface MetricPoint {
  timestamp: string;
  value: number;
}

export interface MetricSeries {
  name: string;
  service: string;
  labels: Record<string, string>;
  points: MetricPoint[];
}

/** A call edge derived from parent/child span pairs across services. */
export interface ServiceDependencyEdge {
  sourceService: string;
  targetService: string;
  callCount: number;
  errorCount: number;
}
