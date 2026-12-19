import { describe, it, expect } from "vitest";
import { isDemoMode } from "@/lib/config/demo-mode";

describe("isDemoMode", () => {
  it("is off by default", () => {
    expect(isDemoMode({})).toBe(false);
    expect(isDemoMode({ DEMO_MODE: "" })).toBe(false);
    expect(isDemoMode({ DEMO_MODE: "false" })).toBe(false);
  });

  it("is on for true / 1 / yes (case-insensitive, trimmed)", () => {
    expect(isDemoMode({ DEMO_MODE: "true" })).toBe(true);
    expect(isDemoMode({ DEMO_MODE: " TRUE " })).toBe(true);
    expect(isDemoMode({ DEMO_MODE: "1" })).toBe(true);
    expect(isDemoMode({ DEMO_MODE: "yes" })).toBe(true);
  });
});
