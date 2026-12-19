import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { resetRepositoryForTests, getRepository } from "@/lib/db/index";
import { resetProvidersForTests } from "@/lib/gemini/index";
import { resetRateLimiterForTests } from "@/lib/security/rate-limit";
import { POST as alertWebhook } from "@/app/api/webhooks/alert/route";

function request(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/webhooks/alert", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const validAlert = {
  service: "postgres",
  alert: "Connection pool limit reached",
  severity: "critical",
  description: "connection pool limit reached, connection timeout",
  timestamp: "2026-02-01T10:00:00.000Z",
};

describe("POST /api/webhooks/alert", () => {
  beforeEach(async () => {
    resetRepositoryForTests();
    resetProvidersForTests();
    resetRateLimiterForTests();
    await getRepository().upsertDocument({
      id: "DOC-1",
      title: "Connection pool runbook",
      body: "diagnose postgres connection pool exhaustion and connection timeout issues",
      docType: "runbook",
      embedding: null,
    });
  });

  it("accepts a Slack-style flat alert and returns a concise structured RCA summary", async () => {
    const response = await alertWebhook(
      request({
        service: "postgres",
        alert: "Connection pool limit reached",
        severity: "critical",
        description: "connection pool limit reached, connection timeout",
        timestamp: "2026-02-01T10:00:00.000Z",
      }),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.incidentId).toMatch(/^ALERT-/);
    expect(body.rootCause).toBe("db_connection_pool_exhaustion");
    expect(typeof body.confidence).toBe("number");
    expect(Array.isArray(body.evidence)).toBe(true);
    expect(body.evidence.length).toBeGreaterThan(0);
    expect(body.evidence[0]).toMatchObject({
      sourceType: "log_event",
      supportType: "supporting",
    });
    expect(body.evidence[0].summary).toContain("connection pool limit reached");
  });

  it("accepts a PagerDuty-style messages payload with title instead of alert", async () => {
    const response = await alertWebhook(
      request({
        messages: [
          {
            event_action: "trigger",
            payload: {
              summary: "Postgres connection timeout spike",
              source: "postgres",
              severity: "error",
              timestamp: "2026-02-01T10:00:00.000Z",
              custom_details: { description: "connection pool limit reached, connection timeout" },
            },
          },
        ],
      }),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rootCause).toBe("db_connection_pool_exhaustion");
    expect(body.evidence.length).toBeGreaterThan(0);
  });

  it("returns 400 for malformed payloads", async () => {
    const cases: unknown[] = [
      {},
      { service: "postgres", severity: "sev1" },
      { service: "", alert: "x", severity: "sev1" },
      { service: "postgres", alert: "x", severity: "nonsense" },
      { service: "postgres", alert: "x", severity: "sev1", timestamp: "not-a-date" },
      { messages: [] },
      { messages: [{ payload: { summary: "x" } }] },
    ];
    for (const payload of cases) {
      const response = await alertWebhook(request(payload));
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toBeTruthy();
    }
  });

  it("returns 400 for invalid JSON", async () => {
    const response = await alertWebhook(request("{not json"));
    expect(response.status).toBe(400);
  });

  describe("ALERT_WEBHOOK_SECRET", () => {
    const originalSecret = process.env.ALERT_WEBHOOK_SECRET;

    afterEach(() => {
      if (originalSecret !== undefined) process.env.ALERT_WEBHOOK_SECRET = originalSecret;
      else delete process.env.ALERT_WEBHOOK_SECRET;
    });

    it("returns 401 when the secret is configured and missing or mismatched", async () => {
      process.env.ALERT_WEBHOOK_SECRET = "s3cret";

      const missing = await alertWebhook(request(validAlert));
      expect(missing.status).toBe(401);

      const wrongBearer = await alertWebhook(request(validAlert, { authorization: "Bearer wrong" }));
      expect(wrongBearer.status).toBe(401);

      const wrongHeader = await alertWebhook(request(validAlert, { "x-webhook-secret": "nope" }));
      expect(wrongHeader.status).toBe(401);
    });

    it("accepts Authorization: Bearer <secret> and x-webhook-secret when configured", async () => {
      process.env.ALERT_WEBHOOK_SECRET = "s3cret";

      const bearer = await alertWebhook(request(validAlert, { authorization: "Bearer s3cret" }));
      expect(bearer.status).toBe(200);

      const header = await alertWebhook(request(validAlert, { "x-webhook-secret": "s3cret" }));
      expect(header.status).toBe(200);
    });

    it("skips secret verification when ALERT_WEBHOOK_SECRET is unset", async () => {
      delete process.env.ALERT_WEBHOOK_SECRET;
      const response = await alertWebhook(request(validAlert));
      expect(response.status).toBe(200);
    });
  });

  it("returns 429 with Retry-After once the rate limit is exceeded", async () => {
    let lastResponse: Response | undefined;
    for (let i = 0; i < 25; i += 1) {
      lastResponse = await alertWebhook(request(validAlert, { "x-forwarded-for": "203.0.113.99" }));
    }
    expect(lastResponse?.status).toBe(429);
    expect(Number(lastResponse?.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });
});
