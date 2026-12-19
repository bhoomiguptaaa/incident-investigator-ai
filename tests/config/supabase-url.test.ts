import { describe, it, expect } from "vitest";
import { normalizeSupabaseUrl } from "@/lib/config/supabase-url";

describe("normalizeSupabaseUrl", () => {
  it("strips a trailing /rest/v1 suffix and trailing slashes", () => {
    expect(normalizeSupabaseUrl("https://project.supabase.co/rest/v1/")).toBe("https://project.supabase.co");
    expect(normalizeSupabaseUrl("https://project.supabase.co/rest/v1")).toBe("https://project.supabase.co");
    expect(normalizeSupabaseUrl("  https://project.supabase.co/  ")).toBe("https://project.supabase.co");
  });

  it("leaves a plain project URL unchanged", () => {
    expect(normalizeSupabaseUrl("https://project.supabase.co")).toBe("https://project.supabase.co");
  });
});
