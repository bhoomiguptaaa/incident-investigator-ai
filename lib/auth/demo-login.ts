import { isDemoMode, type DemoModeEnv } from "@/lib/config/demo-mode";

// Built-in non-admin account for local/mock auth only. Never used when real
// Supabase Auth is configured: a real deployment must provide
// DEMO_USER_EMAIL and DEMO_USER_PASSWORD for a regular (non-admin) user.
export const DEFAULT_MOCK_DEMO_EMAIL = "demo@incident-investigator.dev";
export const DEFAULT_MOCK_DEMO_PASSWORD = "DemoPass123!";

export interface DemoLoginEnv extends DemoModeEnv {
  DEMO_USER_EMAIL?: string;
  DEMO_USER_PASSWORD?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
}

export interface DemoLoginConfig {
  email: string;
  password: string;
  configured: boolean;
  source: "env" | "mock-default";
  mode: "supabase" | "mock";
}

/**
 * Resolves demo-login credentials. Returns null when DEMO_MODE is off so the
 * demo login path is fully disabled outside demo mode.
 */
export function getDemoLoginConfig(env: DemoLoginEnv = process.env): DemoLoginConfig | null {
  if (!isDemoMode(env)) return null;

  const hasRealAuth = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const envEmail = env.DEMO_USER_EMAIL?.trim().toLowerCase() ?? "";
  const envPassword = env.DEMO_USER_PASSWORD ?? "";

  if (envEmail && envPassword) {
    return {
      email: envEmail,
      password: envPassword,
      configured: true,
      source: "env",
      mode: hasRealAuth ? "supabase" : "mock",
    };
  }

  if (!hasRealAuth) {
    return {
      email: DEFAULT_MOCK_DEMO_EMAIL,
      password: DEFAULT_MOCK_DEMO_PASSWORD,
      configured: true,
      source: "mock-default",
      mode: "mock",
    };
  }

  // Real auth without explicit demo credentials: do not guess or use the mock default.
  return {
    email: envEmail,
    password: "",
    configured: false,
    source: "env",
    mode: "supabase",
  };
}
