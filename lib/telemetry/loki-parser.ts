import type { TelemetryLogRecord } from "@/lib/telemetry/types";
import {
  asRecord,
  asArray,
  inferLogLevel,
  nanosToIso,
  normalizeLogLevel,
  parseJsonInput,
  readString,
  toAttributesRecord,
  type AttributeValue,
} from "@/lib/telemetry/parse-utils";

const STRUCTURED_LOG_FIELDS = new Set([
  "msg",
  "message",
  "log",
  "level",
  "severity",
  "severity_text",
  "time",
  "timestamp",
  "ts",
  "trace_id",
  "traceId",
  "span_id",
  "spanId",
]);

/**
 * Converts a Loki `/loki/api/v1/query_range` response into internal
 * structured log records. Each value is `[timestampNanos, line]`; the line
 * is parsed as JSON when possible (msg/message, level, trace_id), otherwise
 * it is kept as the raw message and its level is inferred.
 */
export function parseLokiQueryRangeResponse(input: unknown): TelemetryLogRecord[] {
  const payload = asRecord(parseJsonInput(input));
  const data = asRecord(payload?.["data"]);
  const logs: TelemetryLogRecord[] = [];

  asArray(data?.["result"]).forEach((streamValue, streamIndex) => {
    const stream = asRecord(streamValue);
    if (!stream) return;

    const streamLabels = toAttributesRecord(stream["stream"]);
    const service =
      readString(streamLabels["service_name"]) ??
      readString(streamLabels["service"]) ??
      readString(streamLabels["app"]) ??
      readString(streamLabels["job"]) ??
      "unknown";
    const streamLevel = normalizeLogLevel(streamLabels["level"] ?? streamLabels["severity"]);

    asArray(stream["values"]).forEach((value, valueIndex) => {
      if (!Array.isArray(value) || value.length < 2) return;

      const timestamp = nanosToIso(value[0]);
      const rawLine = readString(value[1]);
      if (timestamp === null || rawLine === undefined) return;

      const parsed = asRecord(parseJsonInput(rawLine));
      const message =
        readString(parsed?.["msg"]) ??
        readString(parsed?.["message"]) ??
        readString(parsed?.["log"]) ??
        rawLine;
      const parsedLevel = normalizeLogLevel(parsed?.["level"] ?? parsed?.["severity"] ?? parsed?.["severity_text"]);

      const attributes: Record<string, AttributeValue> = { ...streamLabels };
      if (parsed) {
        for (const [key, rawValue] of Object.entries(parsed)) {
          if (STRUCTURED_LOG_FIELDS.has(key)) continue;
          if (typeof rawValue === "string") attributes[key] = rawValue;
          else if (typeof rawValue === "number" && Number.isFinite(rawValue)) attributes[key] = rawValue;
          else if (typeof rawValue === "boolean") attributes[key] = rawValue;
        }
      }

      logs.push({
        id: `loki-${streamIndex}-${valueIndex}-${String(value[0])}`,
        timestamp,
        service,
        level: parsedLevel ?? streamLevel ?? inferLogLevel(message),
        message,
        traceId:
          readString(parsed?.["trace_id"]) ??
          readString(parsed?.["traceId"]) ??
          readString(streamLabels["trace_id"]) ??
          null,
        spanId:
          readString(parsed?.["span_id"]) ??
          readString(parsed?.["spanId"]) ??
          readString(streamLabels["span_id"]) ??
          null,
        attributes,
      });
    });
  });

  return logs.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));
}
