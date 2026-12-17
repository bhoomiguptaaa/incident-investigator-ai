import {
  startServiceServer,
  type FaultRouteContext,
  type FaultRouteResponse,
} from "../fault-server";

const CHECKOUT_SERVICE_URL = (process.env.CHECKOUT_SERVICE_URL ?? "http://checkout-service:8080").replace(/\/$/, "");
const INVENTORY_SERVICE_URL = (process.env.INVENTORY_SERVICE_URL ?? "http://inventory-service:8080").replace(
  /\/$/,
  "",
);

/**
 * Forwards the client request to a downstream service, passing the current
 * trace/span ids so the whole call chain lands in one trace.
 */
async function forward(url: string, context: FaultRouteContext): Promise<FaultRouteResponse> {
  const response = await fetch(url, {
    method: "GET",
    headers: {
      "x-trace-id": context.traceId,
      "x-parent-span-id": context.spanId,
    },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    // Keep the plain-text body.
  }
  return { status: response.status, body };
}

startServiceServer({
  serviceName: "gateway",
  baseLatencyMs: 8,
  routes: {
    "/api/checkout": (context) => forward(`${CHECKOUT_SERVICE_URL}/checkout`, context),
    "/api/inventory": (context) => forward(`${INVENTORY_SERVICE_URL}/inventory`, context),
  },
});
