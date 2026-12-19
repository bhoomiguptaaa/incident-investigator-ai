export interface DemoModeEnv {
  DEMO_MODE?: string;
  [key: string]: string | undefined;
}

/**
 * Demo mode is opt-in via DEMO_MODE=true (or 1/yes). It pre-seeds a small
 * public demo dataset into the in-memory repository when Supabase is not
 * configured, and lets live Gemini quota errors fall back to the
 * deterministic mock provider so a public demo stays usable.
 */
export function isDemoMode(env: DemoModeEnv = process.env): boolean {
  const raw = env.DEMO_MODE?.trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}
