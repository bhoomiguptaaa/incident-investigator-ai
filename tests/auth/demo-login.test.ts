import { describe, it, expect } from "vitest";
import {
  DEFAULT_MOCK_DEMO_EMAIL,
  DEFAULT_MOCK_DEMO_PASSWORD,
  getDemoLoginConfig,
  type DemoLoginEnv,
} from "@/lib/auth/demo-login";

const REAL_AUTH_ENV: DemoLoginEnv = {
  DEMO_MODE: "true",
  NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
};

describe("getDemoLoginConfig", () => {
  it("returns null when DEMO_MODE is off", () => {
    expect(getDemoLoginConfig({})).toBeNull();
    expect(getDemoLoginConfig({ DEMO_MODE: "false", DEMO_USER_EMAIL: "demo@example.com", DEMO_USER_PASSWORD: "DemoPass123!" })).toBeNull();
  });

  it("uses the built-in mock demo account when DEMO_MODE=true and no real auth is configured", () => {
    const config = getDemoLoginConfig({ DEMO_MODE: "true" });
    expect(config).toEqual({
      email: DEFAULT_MOCK_DEMO_EMAIL,
      password: DEFAULT_MOCK_DEMO_PASSWORD,
      configured: true,
      source: "mock-default",
      mode: "mock",
    });
  });

  it("uses explicit DEMO_USER_EMAIL/DEMO_USER_PASSWORD in mock mode", () => {
    const config = getDemoLoginConfig({
      DEMO_MODE: "true",
      DEMO_USER_EMAIL: "  Demo.User@Example.com ",
      DEMO_USER_PASSWORD: "CustomPass123!",
    });
    expect(config).toMatchObject({
      email: "demo.user@example.com",
      password: "CustomPass123!",
      configured: true,
      source: "env",
      mode: "mock",
    });
  });

  it("does not fall back to the built-in mock credentials when real Supabase Auth is configured", () => {
    const config = getDemoLoginConfig(REAL_AUTH_ENV);
    expect(config).toMatchObject({ configured: false, mode: "supabase", source: "env" });
    expect(config?.password).toBe("");
  });

  it("uses explicit env credentials when real Supabase Auth is configured", () => {
    const config = getDemoLoginConfig({
      ...REAL_AUTH_ENV,
      DEMO_USER_EMAIL: "demo@example.com",
      DEMO_USER_PASSWORD: "SupabaseDemo123!",
    });
    expect(config).toMatchObject({
      email: "demo@example.com",
      password: "SupabaseDemo123!",
      configured: true,
      source: "env",
      mode: "supabase",
    });
  });
});
