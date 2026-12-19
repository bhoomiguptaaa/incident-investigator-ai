/**
 * Supabase project URLs are sometimes copied from the dashboard with the REST
 * endpoint suffix included (e.g. "https://<ref>.supabase.co/rest/v1/"). The
 * supabase-js client appends "/rest/v1" itself, so a stored suffix produces
 * "/rest/v1/rest/v1/..." and PostgREST rejects every request with PGRST125.
 * Normalize to the bare project origin before creating any client.
 */
export function normalizeSupabaseUrl(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/rest\/v1$/i, "")
    .replace(/\/+$/, "");
}
