import type { LogLevel } from "@/lib/types";

/**
 * Parses a nanosecond-precision epoch value (string or finite number) into a BigInt.
 * Using BigInt avoids IEEE-754 precision loss above 2^53 (~9e15, whereas modern
 * Unix nanosecond timestamps are ~1.77e18).
 */
export function parseUnixNanoToBigInt(value: string | number): bigint {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`Invalid nanosecond timestamp number: ${String(value)}`);
    }
    return BigInt(Math.trunc(value));
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid nanosecond timestamp string: "${value}"`);
  }
  return BigInt(trimmed);
}

/** Converts a Unix nanosecond timestamp into an ISO-8601 UTC string. */
export function unixNanoToIso(value: string | number): string {
  const ns = parseUnixNanoToBigInt(value);
  const ms = Number(ns / 1_000_000n);
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Out-of-range nanosecond timestamp: ${String(value)}`);
  }
  return date.toISOString();
}

const LEVEL_MAP: Record<string, LogLevel> = {
  fatal: "fatal",
  panic: "fatal",
  critical: "fatal",
  crit: "fatal",
  emerg: "fatal",
  emergency: "fatal",
  error: "error",
  err: "error",
  severe: "error",
  warn: "warn",
  warning: "warn",
  info: "info",
  information: "info",
  notice: "info",
  debug: "debug",
  trace: "debug",
};

/** Maps arbitrary log level strings onto the internal `LogLevel` union. */
export function normalizeLogLevel(raw: unknown, fallback: LogLevel = "info"): LogLevel {
  if (typeof raw !== "string") return fallback;
  const key = raw.trim().toLowerCase();
  return LEVEL_MAP[key] ?? fallback;
}

/** Extracts an internal service identifier from Prometheus/Loki/OTel label maps. */
export function resolveServiceFromLabels(
  labels: Record<string, string | undefined> | undefined,
  fallback = "unknown-service",
): string {
  if (!labels) return fallback;
  const candidates = [
    labels.service,
    labels.service_name,
    labels["service.name"],
    labels.app,
    labels.container,
    labels.job,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return fallback;
}
