/**
 * Seeds the small public demo dataset (5 incidents with telemetry,
 * pre-computed ranked root causes and evidence citations, runbook
 * embeddings, and observability metrics) into the configured repository.
 *
 * Run against a real Supabase project by setting SUPABASE_URL (the bare
 * project URL, without /rest/v1/) and SUPABASE_SERVICE_ROLE_KEY, then:
 *   npm run seed:demo
 *
 * Uses deterministic mock LLM/embedding providers, so it never calls Gemini.
 */
import { getRepository } from "@/lib/db/index";
import { seedDemoDataset } from "@/lib/db/demo-seed";

async function main() {
  const summary = await seedDemoDataset(getRepository());

  console.log("Demo seed complete. Inserted counts per table:");
  console.log(`  services:              ${summary.services}`);
  console.log(`  service_dependencies:  ${summary.dependencies}`);
  console.log(`  incidents:             ${summary.incidents}`);
  console.log(`  log_events:            ${summary.logEvents}`);
  console.log(`  metric_events:         ${summary.metricEvents}`);
  console.log(`  documents:             ${summary.documents}`);
  console.log(`  analysis_runs:         ${summary.analysisRuns}`);
  console.log(`  predictions:           ${summary.predictions}`);
  console.log(`  evidence:              ${summary.evidence}`);
  console.log(`  recommendations:       ${summary.recommendations}`);
  console.log(`  investigation_metrics: ${summary.metrics}`);

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log(
      "Note: SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY are not set, so this ran against an in-memory repository " +
        "that does not persist across processes. Set those env vars to seed a real Supabase database.",
    );
  }
}

if (process.argv[1] === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error("Demo seed failed:", error);
    process.exitCode = 1;
  });
}

export { main };
