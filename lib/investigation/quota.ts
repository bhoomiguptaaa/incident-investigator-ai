/** True when an upstream provider error message indicates a 429 / quota failure. */
export function isUpstreamQuotaError(message: string): boolean {
  return /\b429\b/.test(message);
}
