import { describe, it, expect } from "vitest";
import { formatUtcDateTime } from "@/lib/format/date";

describe("formatUtcDateTime", () => {
  it("formats in UTC with an explicit UTC suffix regardless of host timezone", () => {
    // 2026-01-01T10:07:00Z is 4:37 PM in Asia/Kolkata (UTC+5:30) but must
    // render as 10:07 AM UTC everywhere.
    const formatted = formatUtcDateTime("2026-01-01T10:07:00.000Z");
    expect(formatted).toContain("10:07");
    expect(formatted).toContain("UTC");
    expect(formatted).not.toContain("4:37");
  });

  it("supports custom date/time styles", () => {
    const formatted = formatUtcDateTime("2026-01-01T10:07:05.000Z", { dateStyle: "short", timeStyle: "medium" });
    expect(formatted).toContain("10:07:05");
    expect(formatted.endsWith(" UTC")).toBe(true);
  });

  it("returns an em dash for null, undefined, or invalid timestamps", () => {
    expect(formatUtcDateTime(null)).toBe("—");
    expect(formatUtcDateTime(undefined)).toBe("—");
    expect(formatUtcDateTime("not-a-date")).toBe("—");
  });
});
