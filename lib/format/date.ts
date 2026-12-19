const DATE_STYLE_VALUES = ["short", "medium"] as const;
const TIME_STYLE_VALUES = ["short", "medium"] as const;

export type DateStyle = (typeof DATE_STYLE_VALUES)[number];
export type TimeStyle = (typeof TIME_STYLE_VALUES)[number];

/**
 * Single shared date/time formatter pinned to UTC. Server components and
 * client components can run in different timezones, so any local-time
 * formatting makes the same incident appear with different times on
 * different pages. Pinning to UTC (and appending the "UTC" suffix) makes
 * every page and both render passes agree.
 */
export function formatUtcDateTime(
  iso: string | null | undefined,
  options: { dateStyle?: DateStyle; timeStyle?: TimeStyle } = {},
): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const formatter = new Intl.DateTimeFormat("en-US", {
    dateStyle: options.dateStyle ?? "medium",
    timeStyle: options.timeStyle ?? "short",
    timeZone: "UTC",
  });
  return `${formatter.format(date)} UTC`;
}
