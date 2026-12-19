import { describe, it, expect } from "vitest";
import { verifyAlertWebhookSecret } from "@/lib/security/webhook-auth";

describe("verifyAlertWebhookSecret", () => {
  it("allows every request when the secret is unset", () => {
    expect(verifyAlertWebhookSecret(new Headers(), {})).toBe(true);
    expect(verifyAlertWebhookSecret(new Headers({ authorization: "Bearer anything" }), {})).toBe(true);
  });

  it("denies a missing or wrong secret when configured", () => {
    expect(verifyAlertWebhookSecret(new Headers(), { ALERT_WEBHOOK_SECRET: "secret" })).toBe(false);
    expect(
      verifyAlertWebhookSecret(new Headers({ authorization: "Bearer wrong" }), { ALERT_WEBHOOK_SECRET: "secret" }),
    ).toBe(false);
    expect(
      verifyAlertWebhookSecret(new Headers({ "x-webhook-secret": "wrong" }), { ALERT_WEBHOOK_SECRET: "secret" }),
    ).toBe(false);
  });

  it("accepts a bearer token or x-webhook-secret header", () => {
    expect(
      verifyAlertWebhookSecret(new Headers({ authorization: "Bearer secret" }), { ALERT_WEBHOOK_SECRET: "secret" }),
    ).toBe(true);
    expect(
      verifyAlertWebhookSecret(new Headers({ "x-webhook-secret": "secret" }), { ALERT_WEBHOOK_SECRET: "secret" }),
    ).toBe(true);
  });
});
