import type { GenerateActionsInput, GenerateCandidatesInput, VerifyCandidateInput } from "@/lib/gemini/types";

function formatEvidence(evidenceCatalog: { id: string; summary: string }[]): string {
  return evidenceCatalog.map((item) => `- [${item.id}] ${item.summary}`).join("\n");
}

export function buildCandidatesPrompt({
  incidentSummary,
  evidenceCatalog,
  maxCandidates,
  validRootCauses,
  serviceTopology,
}: GenerateCandidatesInput): string {
  const rootCauseRule =
    validRootCauses && validRootCauses.length > 0
      ? `- "rootCause" MUST be exactly one of these values (choose the closest match, do not paraphrase or invent a new one): ${validRootCauses.join(", ")}.`
      : null;
  const topologyRule = serviceTopology
    ? "- Use the service topology below: prefer root causes on upstream faulting services (callees/dependencies) over downstream callers (the services that call them) that only report 502, timeout, or latency cascade symptoms."
    : null;

  return [
    "You are an SRE investigating a production incident. Given the incident summary and a catalog of evidence items (each with a stable ID), propose the most likely root causes.",
    "",
    "Rules:",
    "- Cite ONLY evidence IDs that appear in the catalog below. Never invent an evidence ID.",
    "- For each candidate, cite the key supporting log, metric, and runbook evidence IDs (e.g. LOG-*, METRIC-*, DOC-*) that justify it.",
    `- Return at most ${maxCandidates} candidates, ordered most likely first.`,
    ...(rootCauseRule ? [rootCauseRule] : []),
    ...(topologyRule ? [topologyRule] : []),
    "- Respond with strict JSON only, matching this shape:",
    '  {"candidates":[{"rootCause":string,"score":number between 0 and 1,"supportingEvidenceIds":string[],"contradictingEvidenceIds":string[]}]}',
    "",
    "Incident summary:",
    incidentSummary,
    ...(serviceTopology ? ["", "Service topology:", serviceTopology] : []),
    "",
    "Evidence catalog:",
    formatEvidence(evidenceCatalog),
  ].join("\n");
}

export function buildVerifyPrompt({ incidentSummary, candidate, evidenceCatalog }: VerifyCandidateInput): string {
  return [
    "You are independently verifying a proposed root cause for a production incident. Review the evidence catalog and decide which cited evidence IDs are genuinely and directly supportive.",
    "",
    "Rules:",
    "- Only include IDs that appear in the catalog below.",
    "- Respond with strict JSON only, matching this shape:",
    '  {"confirmedEvidenceIds":string[]}',
    "",
    "Incident summary:",
    incidentSummary,
    "",
    "Proposed root cause:",
    candidate.rootCause,
    "",
    "Cited supporting evidence IDs:",
    candidate.supportingEvidenceIds.join(", ") || "(none cited)",
    "",
    "Evidence catalog:",
    formatEvidence(evidenceCatalog),
  ].join("\n");
}

export function buildActionsPrompt({ incidentSummary, finalRootCause, evidenceCatalog }: GenerateActionsInput): string {
  return [
    "You are an SRE recommending remediation steps for a confirmed production incident root cause.",
    "",
    "Rules:",
    "- Return 2 to 4 short, concrete, imperative actions.",
    "- Respond with strict JSON only, matching this shape:",
    '  {"actions":string[]}',
    "",
    "Incident summary:",
    incidentSummary,
    "",
    "Confirmed root cause:",
    finalRootCause,
    "",
    "Supporting evidence catalog:",
    formatEvidence(evidenceCatalog),
  ].join("\n");
}
