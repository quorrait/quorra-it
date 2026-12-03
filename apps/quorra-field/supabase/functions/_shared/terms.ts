/**
 * Version the owner accepted. Privacy Policy effective November 10, 2026
 * (https://quorradispatch.com/privacy/). Terms of Service effective January 1, 2026
 * (https://www.quorrait.com/terms.html).
 */
export const TERMS_VERSION = "2026-11-10";

/** The signup form sends true. The Checkout Session stores "1". */
export function acceptedTerms(value: unknown): boolean {
  return value === true || value === "true" || value === "1";
}
