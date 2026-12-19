import { NextResponse } from "next/server";
import { getAuthProviderForRequest } from "@/lib/auth/request-context";
import { getDemoLoginConfig } from "@/lib/auth/demo-login";
import { consumeRateLimit, getRateLimiter, rateLimitResponseHeaders } from "@/lib/security/rate-limit";
import { withRequestLog } from "@/lib/observability/request-log";

function applyCookies(response: NextResponse, cookies: string[]): NextResponse {
  for (const cookie of cookies) response.headers.append("set-cookie", cookie);
  return response;
}

export const dynamic = "force-dynamic";

export const POST = withRequestLog("auth.demo", async (request: Request) => {
  const config = getDemoLoginConfig();
  if (!config) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const clientKey = request.headers.get("x-forwarded-for") ?? "unknown";
  const rateLimitResult = await consumeRateLimit(getRateLimiter(), `auth:${clientKey}`);
  if (!rateLimitResult.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded. Try again shortly." },
      { status: 429, headers: rateLimitResponseHeaders(rateLimitResult) },
    );
  }

  if (!config.configured) {
    return NextResponse.json(
      { error: "Demo login is not configured for this deployment." },
      { status: 503 },
    );
  }

  const { provider, takeSetCookieHeaders } = getAuthProviderForRequest(request);
  try {
    let result = await provider.signInWithPassword(config.email, config.password);

    // In mock mode a built-in demo account may not exist yet. Create it on
    // first use; an existing account with another password stays a login error.
    if (result.error && provider.name === "mock") {
      const created = await provider.signUp(config.email, config.password);
      if (!created.error) {
        result = created;
      } else if (created.error !== "An account with this email already exists.") {
        result = created;
      }
    }

    const response = result.error
      ? NextResponse.json({ error: result.error }, { status: 401 })
      : NextResponse.json({ ok: true });
    return applyCookies(response, takeSetCookieHeaders());
  } catch (error) {
    console.error("Demo login failed:", error);
    return NextResponse.json(
      { error: "Demo login is temporarily unavailable. Try again." },
      { status: 500 },
    );
  }
});
