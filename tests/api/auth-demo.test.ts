import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { resetMockAuthProviderForTests } from "@/lib/auth/mock-auth-provider";
import { resetRateLimiterForTests } from "@/lib/security/rate-limit";
import { POST as postDemoLogin } from "@/app/api/auth/demo/route";
import { POST as postLogin } from "@/app/api/auth/login/route";

const ENV_KEYS = [
  "DEMO_MODE",
  "DEMO_USER_EMAIL",
  "DEMO_USER_PASSWORD",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
] as const;

const originalEnv: Record<string, string | undefined> = {};

function demoRequest(ip = "203.0.113.7"): Request {
  return new Request("http://localhost/api/auth/demo", {
    method: "POST",
    headers: { "x-forwarded-for": ip },
  });
}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    originalEnv[key] = process.env[key];
    delete process.env[key];
  }
  resetMockAuthProviderForTests();
  resetRateLimiterForTests();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  resetMockAuthProviderForTests();
  resetRateLimiterForTests();
});

describe("POST /api/auth/demo", () => {
  it("is disabled (404) when DEMO_MODE is off", async () => {
    process.env.DEMO_MODE = "false";
    const response = await postDemoLogin(demoRequest());
    expect(response.status).toBe(404);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("logs in the mock demo user when DEMO_MODE=true and sets a session cookie", async () => {
    process.env.DEMO_MODE = "true";
    const first = await postDemoLogin(demoRequest());
    expect(first.status).toBe(200);
    expect(first.headers.get("set-cookie")).toContain("mock-session");

    // A second click should sign in the already-created demo account cleanly.
    const second = await postDemoLogin(demoRequest());
    expect(second.status).toBe(200);
    expect(second.headers.get("set-cookie")).toContain("mock-session");
  });

  it("uses DEMO_USER_EMAIL/DEMO_USER_PASSWORD when set, and those credentials can also log in normally", async () => {
    process.env.DEMO_MODE = "true";
    process.env.DEMO_USER_EMAIL = "demo-user@example.com";
    process.env.DEMO_USER_PASSWORD = "DemoUser123!";

    const demo = await postDemoLogin(demoRequest());
    expect(demo.status).toBe(200);

    const login = await postLogin(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.8" },
        body: JSON.stringify({ email: "demo-user@example.com", password: "DemoUser123!" }),
      }),
    );
    expect(login.status).toBe(200);
  });

  it("returns 503 when real Supabase Auth is configured but demo credentials are not set", async () => {
    process.env.DEMO_MODE = "true";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

    const response = await postDemoLogin(demoRequest());
    expect(response.status).toBe(503);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("returns 429 with Retry-After once the rate limit is exceeded", async () => {
    process.env.DEMO_MODE = "true";
    let lastResponse: Response | undefined;
    for (let i = 0; i < 25; i += 1) {
      lastResponse = await postDemoLogin(demoRequest("203.0.113.9"));
    }
    expect(lastResponse?.status).toBe(429);
    expect(Number(lastResponse?.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });
});
