"use client";

import { useEffect, useState } from "react";
import type { IncidentStatus, Severity } from "@/lib/types";
import { SeverityBadge } from "@/components/SeverityBadge";
import { StatusBadge } from "@/components/StatusBadge";

interface StickyIncidentHeaderProps {
  incidentId: string;
  title: string;
  severity: Severity;
  status: IncidentStatus;
  hasPreviousRun: boolean;
}

export function StickyIncidentHeader({
  incidentId,
  title,
  severity,
  status,
  hasPreviousRun,
}: StickyIncidentHeaderProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const hero = document.getElementById("incident-hero");
    if (!hero || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setVisible(!entry.isIntersecting);
      },
      { rootMargin: "-1px 0px 0px 0px", threshold: 0 },
    );
    observer.observe(hero);
    return () => observer.disconnect();
  }, []);

  function handleInvestigate(): void {
    const section = document.getElementById("investigation");
    section?.scrollIntoView({ behavior: "smooth", block: "start" });
    const button = document.getElementById("investigate-button");
    if (button instanceof HTMLElement) button.click();
  }

  if (!visible) return null;

  return (
    <div className="sticky top-0 z-30 -mx-6 flex items-center gap-3 border-b border-slate-800 bg-slate-950/95 px-6 py-2 backdrop-blur">
      <SeverityBadge severity={severity} />
      <StatusBadge status={status} />
      <span className="hidden shrink-0 font-mono text-xs text-slate-500 sm:inline">{incidentId}</span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-200">{title}</span>
      <button
        type="button"
        onClick={handleInvestigate}
        className="shrink-0 rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400"
      >
        {hasPreviousRun ? "Re-investigate" : "Investigate"}
      </button>
    </div>
  );
}
