/**
 * Shared HTTP server used by the four docker-compose simulator services.
 *
 * Besides serving each service's real route, it supports two control paths
 * used by `npm run fault:inject`:
 *
 *   POST   /__fault      set a fault ({mode, latencyMs, errorRate}); clears telemetry
 *   DELETE /__fault      clear the fault (telemetry is kept)
 *   GET    /__telemetry  export collected spans/logs/metrics in OTLP, Prometheus,
 *                        and Loki JSON shapes so scripts/inject-fault.ts can
 *                        normalize them with lib/telemetry parsers
 *
 * The "db_exhaustion" mode is a simulated pool-exhaustion state (latency and
 * 500s with pool metrics), not an actual saturation of Postgres connections:
 * it needs no database client and cannot damage the local stack.
 */
import http from "node:http";
import { randomBytes } from "node:crypto";

export type FaultMode = "none" | "http_500" | "latency" | "db_exhaustion";

export const FAULT_MODES: readonly FaultMode[] = ["none", "http_500", "latency", "db_exhaustion"];

export interface FaultConfig {
  mode: FaultMode;
  latencyMs: number;
  errorRate: number;
  activatedAt: string | null;
}

export interface FaultRouteContext {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: http.IncomingHttpHeaders;
  body: string;
  traceId: string;
  spanId: string;
}

export interface FaultRouteResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

export type FaultRouteHandler = (context: FaultRouteContext) => Promise<FaultRouteResponse> | FaultRouteResponse;

export interface ServiceServerOptions {
  serviceName: string;
  /** Baseline latency every request pays, in milliseconds. */
  baseLatencyMs?: number;
  routes: Record<string, FaultRouteHandler>;
}

interface RecordedSpan {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  status: { code: number; message?: string };
  attributes: Array<{ key: string; value: { stringValue?: string; intValue?: string } }>;
}

interface RecordedLog {
  timestamp: string;
  level: string;
  message: string;
  traceId: string;
  spanId: string;
  attributes: Record<string, string | number>;
}

interface RouteStats {
  count: number;
  errors: number;
  totalMs: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function randomHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function errorDetailOf(body: unknown): string | null {
  const detail = asRecord(body)?.["error"];
  return typeof detail === "string" ? detail : null;
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function spanAttribute(key: string, value: string | number): RecordedSpan["attributes"][number] {
  if (typeof value === "number") {
    return { key, value: { intValue: String(Math.round(value)) } };
  }
  return { key, value: { stringValue: value } };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function startServiceServer(options: ServiceServerOptions): http.Server {
  const { serviceName, routes } = options;
  const port = Number(process.env.PORT ?? 8080);
  const baseLatencyMs = options.baseLatencyMs ?? 0;

  let fault: FaultConfig = { mode: "none", latencyMs: 0, errorRate: 1, activatedAt: null };
  let spans: RecordedSpan[] = [];
  let logs: RecordedLog[] = [];
  const requestStats = new Map<string, RouteStats>();
  let dbFaultObserved = false;
  let dbPoolWaitMs = 0;

  function resetTelemetry(): void {
    spans = [];
    logs = [];
    requestStats.clear();
    dbFaultObserved = false;
    dbPoolWaitMs = 0;
  }

  function recordTelemetry(params: {
    method: string;
    path: string;
    traceId: string;
    spanId: string;
    parentSpanId: string | null;
    startedAt: number;
    durationMs: number;
    response: FaultRouteResponse;
  }): void {
    const { method, path, traceId, spanId, parentSpanId, startedAt, durationMs, response } = params;
    const errorDetail = errorDetailOf(response.body);
    const failed = response.status >= 400;

    spans.push({
      traceId,
      spanId,
      parentSpanId,
      name: `${method} ${path}`,
      kind: 2,
      startTimeUnixNano: (BigInt(startedAt) * 1_000_000n).toString(),
      endTimeUnixNano: (BigInt(startedAt + Math.round(durationMs)) * 1_000_000n).toString(),
      status: failed
        ? { code: 2, message: errorDetail ?? `${method} ${path} failed with status ${response.status}` }
        : { code: 1 },
      attributes: [
        spanAttribute("http.method", method),
        spanAttribute("http.route", path),
        spanAttribute("http.status_code", response.status),
      ],
    });

    const level = response.status >= 500 ? "error" : response.status >= 400 ? "warn" : "info";
    const message =
      response.status >= 400
        ? `${method} ${path} failed with status ${response.status}${errorDetail ? `: ${errorDetail}` : ""}`
        : `${method} ${path} completed with status ${response.status}`;
    logs.push({
      timestamp: new Date(startedAt).toISOString(),
      level,
      message,
      traceId,
      spanId,
      attributes: { "http.status_code": response.status, "http.method": method, "http.route": path },
    });

    const stats = requestStats.get(path) ?? { count: 0, errors: 0, totalMs: 0 };
    stats.count += 1;
    stats.totalMs += durationMs;
    if (response.status >= 500) stats.errors += 1;
    requestStats.set(path, stats);

    if (fault.mode === "db_exhaustion" && response.status >= 500) {
      dbFaultObserved = true;
      dbPoolWaitMs = Math.max(dbPoolWaitMs, durationMs);
    }
  }

  function buildMetricExport(): unknown {
    const timestamp = Date.now() / 1000;
    const result: Array<{ metric: Record<string, string>; value: [number, string] }> = [];

    for (const [route, stats] of requestStats) {
      const average = stats.count > 0 ? Math.round((stats.totalMs / stats.count) * 100) / 100 : 0;
      result.push(
        { metric: { __name__: "http_requests_total", job: serviceName, route }, value: [timestamp, String(stats.count)] },
        { metric: { __name__: "http_errors_total", job: serviceName, route }, value: [timestamp, String(stats.errors)] },
        { metric: { __name__: "http_request_duration_ms", job: serviceName, route }, value: [timestamp, String(average)] },
      );
    }

    if (dbFaultObserved) {
      result.push(
        { metric: { __name__: "db_pool_active_connections", job: serviceName }, value: [timestamp, "100"] },
        {
          metric: { __name__: "db_pool_wait_ms", job: serviceName },
          value: [timestamp, String(Math.round(dbPoolWaitMs))],
        },
      );
    }

    return { status: "success", data: { resultType: "vector", result } };
  }

  function buildLogExport(): unknown {
    const valuesByLevel = new Map<string, Array<[string, string]>>();
    for (const log of logs) {
      const line = JSON.stringify({
        msg: log.message,
        level: log.level,
        trace_id: log.traceId,
        span_id: log.spanId,
        ...log.attributes,
      });
      const nanos = (BigInt(Date.parse(log.timestamp)) * 1_000_000n).toString();
      const values = valuesByLevel.get(log.level) ?? [];
      values.push([nanos, line]);
      valuesByLevel.set(log.level, values);
    }

    return {
      status: "success",
      data: {
        resultType: "streams",
        result: [...valuesByLevel.entries()].map(([level, values]) => ({
          stream: { service_name: serviceName, level },
          values,
        })),
      },
    };
  }

  function buildTelemetryExport(): unknown {
    return {
      service: serviceName,
      fault: { ...fault },
      traceExport: {
        resourceSpans: [
          {
            resource: { attributes: [{ key: "service.name", value: { stringValue: serviceName } }] },
            scopeSpans: [{ scope: { name: "simulator/fault-server" }, spans }],
          },
        ],
      },
      metricExport: buildMetricExport(),
      logExport: buildLogExport(),
    };
  }

  async function handleFaultControl(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    method: string,
  ): Promise<void> {
    if (method === "DELETE") {
      fault = { mode: "none", latencyMs: 0, errorRate: 1, activatedAt: null };
      sendJson(res, 200, { service: serviceName, fault });
      return;
    }

    if (method !== "POST") {
      sendJson(res, 405, { error: "method not allowed" });
      return;
    }

    const body = await readBody(req);
    let parsed: Record<string, unknown>;
    try {
      parsed = asRecord(JSON.parse(body)) ?? {};
    } catch {
      sendJson(res, 400, { error: "request body must be JSON" });
      return;
    }

    const mode = typeof parsed["mode"] === "string" ? (parsed["mode"] as FaultMode) : undefined;
    if (!mode || !FAULT_MODES.includes(mode)) {
      sendJson(res, 400, { error: `mode must be one of ${FAULT_MODES.join(", ")}` });
      return;
    }

    const requestedLatency = typeof parsed["latencyMs"] === "number" ? clamp(parsed["latencyMs"], 0, 60_000) : null;
    const requestedErrorRate = typeof parsed["errorRate"] === "number" ? clamp(parsed["errorRate"], 0, 1) : null;

    fault = {
      mode,
      latencyMs: requestedLatency ?? (mode === "latency" ? 2500 : 0),
      errorRate: requestedErrorRate ?? 1,
      activatedAt: mode === "none" ? null : new Date().toISOString(),
    };
    resetTelemetry();
    sendJson(res, 200, { service: serviceName, fault });
  }

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;

    if (pathname === "/health") {
      sendJson(res, 200, { status: "ok", service: serviceName, fault: fault.mode });
      return;
    }

    if (pathname === "/__fault") {
      await handleFaultControl(req, res, method);
      return;
    }

    if (pathname === "/__telemetry") {
      sendJson(res, 200, buildTelemetryExport());
      return;
    }

    const handler = routes[pathname];
    const traceId = headerValue(req.headers["x-trace-id"]) ?? randomHex(16);
    const parentSpanId = headerValue(req.headers["x-parent-span-id"]) ?? null;
    const spanId = randomHex(8);
    const startedAt = Date.now();
    const body = await readBody(req);

    const delayMs =
      fault.mode === "latency" && handler ? baseLatencyMs + fault.latencyMs : baseLatencyMs;
    if (delayMs > 0) await sleep(delayMs);

    const injectError =
      handler !== undefined &&
      (fault.mode === "http_500" || fault.mode === "db_exhaustion") &&
      Math.random() < fault.errorRate;

    let response: FaultRouteResponse;
    if (!handler) {
      response = { status: 404, body: { error: "not found" } };
    } else if (injectError) {
      response = {
        status: 500,
        body: {
          error:
            fault.mode === "db_exhaustion"
              ? "connection timeout waiting for pool"
              : "internal server error",
        },
      };
    } else {
      try {
        response = await handler({
          method,
          path: pathname,
          query: url.searchParams,
          headers: req.headers,
          body,
          traceId,
          spanId,
        });
      } catch (error) {
        response = {
          status: 502,
          body: { error: error instanceof Error ? error.message : "upstream request failed" },
        };
      }
    }

    const durationMs = Date.now() - startedAt;
    recordTelemetry({ method, path: pathname, traceId, spanId, parentSpanId, startedAt, durationMs, response });
    sendJson(res, response.status, response.body, response.headers);
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      console.error(`${serviceName} request failed`, error);
      if (!res.headersSent) {
        sendJson(res, 500, { error: "internal server error" });
      } else {
        res.end();
      }
    });
  });

  // Inside Docker the service must listen on every interface so other
  // containers can reach it through the compose network.
  server.listen(port, process.env.HOST ?? "0.0.0.0", () => {
    console.log(`${serviceName} listening on port ${port}`);
  });

  return server;
}
