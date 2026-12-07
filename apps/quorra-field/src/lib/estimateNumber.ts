/** Next estimate number for a new quote.
 * Continues from the highest number already on the account.
 * A business with no estimates starts at 1001.
 */
export function nextEstimateNumber(numbers: readonly unknown[]): number {
  let max = 0;
  let any = false;
  for (const raw of numbers) {
    const n = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(n)) continue;
    any = true;
    if (n > max) max = n;
  }
  return any ? max + 1 : 1001;
}
