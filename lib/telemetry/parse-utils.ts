import type { LogLevel } from "@/lib/types";

export type AttributeValue = string | number | boolean;

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Reads a non-empty string, also accepting finite numbers (e.g. Prometheus labels). */
export function readString(value: unknown): string | undefined {
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/** Reads a finite number from a number or numeric string; rejects "NaN"/"Inf". */
export function readNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** Parses JSON strings; any other input is returned unchanged. Invalid JSON yields null. */
export function parseJsonInput(input: unknown): unknown {
  if (typeof input !== "string") return input;
  try {
    return JSON.parse(input) as unknown;
  } catch {
    return null;
  }
}

function toBigInt(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return BigInt(value.trim());
  return null;
}

/** Converts Unix nanoseconds to epoch milliseconds. */
export function nanosToEpochMs(value: unknown): number | null {
  const nanos = toBigInt(value);
  if (nanos === null) return null;
  const millis = Number(nanos / 1_000_000n);
  return Number.isFinite(millis) ? millis : null;
}

/** Converts Unix nanoseconds (OTel/Loki) to an ISO-8601 timestamp. */
export function nanosToIso(value: unknown): string | null {
  const millis = nanosToEpochMs(value);
  if (millis === null) return null;
  const date = new Date(millis);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Converts a Prometheus epoch-seconds sample timestamp to ISO-8601. */
export function secondsToIso(value: unknown): string | null {
  const seconds = readNumber(value);
  if (seconds === undefined) return null;
  const date = new Date(Math.round(seconds * 1000));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parseOtelAttributeValue(value: unknown): AttributeValue | undefined {
  const record = asRecord(value);
  if (!record) return undefined;

  const stringValue = readString(record["stringValue"]);
  if (stringValue !== undefined) return stringValue;

  const intValue = readNumber(record["intValue"]);
  if (intValue !== undefined) return intValue;

  const doubleValue = readNumber(record["doubleValue"]);
  if (doubleValue !== undefined) return doubleValue;

  const boolValue = record["boolValue"];
  if (typeof boolValue === "boolean") return boolValue;

  if (record["arrayValue"] !== undefined || record["kvlistValue"] !== undefined) {
    return JSON.stringify(record["arrayValue"] ?? record["kvlistValue"]);
  }

  return undefined;
}

/** Flattens an OpenTelemetry attribute list (`[{key, value}]`) into a plain object. */
export function otelAttributesToRecord(value: unknown): Record<string, AttributeValue> {
  const attributes: Record<string, AttributeValue> = {};
  for (const entry of asArray(value)) {
    const record = asRecord(entry);
    const key = readString(record?.["key"]);
    if (!key) continue;
    const parsed = parseOtelAttributeValue(record?.["value"]);
    if (parsed !== undefined) attributes[key] = parsed;
  }
  return attributes;
}

/** Copies a plain string/number/boolean map (Loki stream labels, query params). */
export function toAttributesRecord(value: unknown): Record<string, AttributeValue> {
  const attributes: Record<string, AttributeValue> = {};
  const record = asRecord(value);
  if (!record) return attributes;
  for (const [key, raw] of Object.entries(record)) {
    if (typeof raw === "string") attributes[key] = raw;
    else if (typeof raw === "number" && Number.isFinite(raw)) attributes[key] = raw;
    else if (typeof raw === "boolean") attributes[key] = raw;
  }
  return attributes;
}

const LEVEL_ALIASES: Record<string, LogLevel> = {
  trace: "debug",
  debug: "debug",
  info: "info",
  information: "info",
  notice: "info",
  warn: "warn",
  warning: "warn",
  error: "error",
  err: "error",
  crit: "fatal",
  critical: "fatal",
  alert: "fatal",
  fatal: "fatal",
  emergency: "fatal",
  emerg: "fatal",
};

/** Maps common log-level spellings onto the app's LogLevel union. */
export function normalizeLogLevel(value: unknown): LogLevel | undefined {
  const text = readString(value)?.trim().toLowerCase();
  return text ? LEVEL_ALIASES[text] : undefined;
}

/** Best-effort level for log lines that do not carry a structured level. */
export function inferLogLevel(message: string): LogLevel {
  if (/\b(fatal|panic|emergency)\b/i.test(message)) return "fatal";
  if (/\b(error|exception|failed|failure|timeout|timed out|refused|exhausted)\b/i.test(message)) return "error";
  if (/\b(warn|warning|slow|retry|retrying|degraded)\b/i.test(message)) return "warn";
  if (/\b(debug|trace)\b/i.test(message)) return "debug";
  return "info";
}
