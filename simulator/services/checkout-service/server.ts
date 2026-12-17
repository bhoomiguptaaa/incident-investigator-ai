import {
  startServiceServer,
  type FaultRouteContext,
  type FaultRouteResponse,
} from "../fault-server";

const PAYMENT_SERVICE_URL = (process.env.PAYMENT_SERVICE_URL ?? "http://payment-service:8080").replace(/\/$/, "");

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
  serviceName: "checkout-service",
  baseLatencyMs: 12,
  routes: {
    "/checkout": async (context) => {
      const payment = await forward(`${PAYMENT_SERVICE_URL}/pay`, context);
      if (payment.status >= 500) {
        return {
          status: 502,
          body: { error: `upstream payment-service failed with status ${payment.status}` },
        };
      }
      return { status: 200, body: { ok: true, service: "checkout-service", payment: payment.body } };
    },
  },
});
