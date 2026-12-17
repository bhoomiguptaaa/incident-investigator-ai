import { describe, it, expect, beforeEach } from "vitest";
import { getRepository, resetRepositoryForTests } from "@/lib/db/index";
import { resetMockAuthProviderForTests } from "@/lib/auth/mock-auth-provider";
import { resetRateLimiterForTests } from "@/lib/security/rate-limit";
import { POST as postSignup } from "@/app/api/auth/signup/route";
import { POST as postUpload } from "@/app/api/incidents/upload/route";

async function signedInCookie(): Promise<string> {
  const response = await postSignup(
    new Request("http://localhost/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email: "telemetry@example.com", password: "password123" }),
    }),
  );
  return response.headers.get("set-cookie")!.split(";")[0]!;
}

function logFile(): File {
  return new File(
    [JSON.stringify({ timestamp: "2026-01-01T00:00:00.000Z", service: "api", level: "error", message: "boom" })],
    "app.log",
  );
}

function otelFile(): File {
  return new File(
    [
      JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout-service" } }] },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
                    spanId: "b2c3d4e5f6071829",
                    name: "POST /checkout",
                    startTimeUnixNano: "1700000000000000000",
                    endTimeUnixNano: "1700000000100000000",
                    status: { code: 2, message: "payment-service timeout" },
                  },
                ],
              },
            ],
          },
        ],
      }),
    ],
    "traces.json",
    { type: "application/json" },
  );
}

function prometheusFile(): File {
  return new File(
    [
      JSON.stringify({
        status: "success",
        data: {
          resultType: "vector",
          result: [
            {
              metric: { __name__: "http_errors_total", job: "checkout-service" },
              value: [1700000001, "7"],
            },
          ],
        },
      }),
    ],
    "metrics.json",
    { type: "application/json" },
  );
}

function lokiFile(): File {
  return new File(
    [
      JSON.stringify({
        status: "success",
        data: {
          resultType: "streams",
          result: [
            {
              stream: { service_name: "payment-service", level: "error" },
              values: [["1700000002000000000", "connection timeout waiting for pool"]],
            },
          ],
        },
      }),
    ],
    "logs.json",
    { type: "application/json" },
  );
}

function uploadRequest(form: FormData, cookie: string): Request {
  return new Request("http://localhost/api/incidents/upload", {
    method: "POST",
    headers: { cookie },
    body: form,
  });
}

describe("POST /api/incidents/upload with telemetry payloads", () => {
  beforeEach(() => {
    resetRepositoryForTests();
    resetMockAuthProviderForTests();
    resetRateLimiterForTests();
  });

  it("accepts optional OTel, Prometheus, and Loki files and merges their log and metric events", async () => {
    const cookie = await signedInCookie();
    const form = new FormData();
    form.set("title", "Checkout failure from telemetry");
    form.set("severity", "sev1");
    form.set("logFile", logFile());
    form.set("otelFile", otelFile());
    form.set("prometheusFile", prometheusFile());
    form.set("lokiFile", lokiFile());

    const response = await postUpload(uploadRequest(form, cookie));
    expect(response.status).toBe(201);
    const body = await response.json();
    // Started at the earliest timestamp across the log line (2026) and telemetry (2023).
    expect(body.incident.startedAt).toBe("2023-11-14T22:13:20.000Z");
    expect(body.incident.affectedServices).toEqual(
      expect.arrayContaining(["api", "checkout-service", "payment-service"]),
    );

    const logEvents = await getRepository().listLogEvents(body.incident.id);
    expect(logEvents.some((e) => e.template === "boom")).toBe(true);
    expect(logEvents.some((e) => e.template === "payment-service timeout")).toBe(true);
    expect(logEvents.some((e) => e.template === "connection timeout waiting for pool")).toBe(true);

    const metricEvents = await getRepository().listMetricEvents(body.incident.id);
    expect(metricEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ service: "checkout-service", metric: "http_errors_total", value: 7 }),
      ]),
    );
  });

  it("keeps existing uploads working when no telemetry files are sent", async () => {
    const cookie = await signedInCookie();
    const form = new FormData();
    form.set("title", "Plain logs");
    form.set("logFile", logFile());

    const response = await postUpload(uploadRequest(form, cookie));
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.incident.affectedServices).toEqual(["api"]);
  });

  it("rejects invalid OTel, Prometheus, Loki, and non-JSON telemetry files without writing data", async () => {
    const cookie = await signedInCookie();
    const invalidCases: Array<[string, File]> = [
      ["otelFile", new File([JSON.stringify({ nope: true })], "bad-otel.json")],
      ["prometheusFile", new File([JSON.stringify({ status: "error", data: {} })], "bad-prom.json")],
      ["lokiFile", new File([JSON.stringify({ status: "success", data: { result: "nope" } })], "bad-loki.json")],
      ["otelFile", new File(["not json"], "bad.json")],
    ];

    for (const [field, file] of invalidCases) {
      const form = new FormData();
      form.set("title", "Bad telemetry");
      form.set("logFile", logFile());
      form.set(field, file);
      const response = await postUpload(uploadRequest(form, cookie));
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBeTruthy();
    }

    expect((await getRepository().listIncidents(null)).length).toBe(0);
  });
});
