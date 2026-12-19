import { timingSafeEqual } from "node:crypto";

interface WebhookSecretEnv {
  ALERT_WEBHOOK_SECRET?: string;
  [key: string]: string | undefined;
}

function safeEqual(a: string, b: string): boolean {
  const aBytes = Buffer.from(a, "utf8");
  const bBytes = Buffer.from(b, "utf8");
  if (aBytes.length !== bBytes.length) return false;
  return timingSafeEqual(aBytes, bBytes);
}

/**
 * Verifies the optional ALERT_WEBHOOK_SECRET on POST /api/webhooks/alert.
 * Accepted forms: `Authorization: Bearer <secret>` or `x-webhook-secret:
 * <secret>`. When ALERT_WEBHOOK_SECRET is unset or empty, verification is
 * skipped (local dev / CI convenience).
 */
export function verifyAlertWebhookSecret(headers: Headers, env: WebhookSecretEnv = process.env): boolean {
  const expected = env.ALERT_WEBHOOK_SECRET?.trim();
  if (!expected) return true;

  const authorization = headers.get("authorization");
  if (authorization) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match?.[1] && safeEqual(match[1], expected)) return true;
  }

  const headerSecret = headers.get("x-webhook-secret");
  if (headerSecret && safeEqual(headerSecret, expected)) return true;

  return false;
}
