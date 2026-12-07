/** Shared helpers for suggested edits attached to source comments. */

export const MAX_SUGGESTION_CHARS = 50_000;

/**
 * Find the passage a suggestion replaces. The passage is identified by its
 * exact text; when it occurs more than once, the occurrence nearest to the
 * comment's anchor wins. Returns -1 when the passage no longer exists.
 */
export function locateSuggestion(source: string, original: string, hint: number): number {
  if (!original) return -1;
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  let index = source.indexOf(original);
  for (let count = 0; index >= 0 && count < 10_000; count += 1) {
    const distance = Math.abs(index - hint);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
    index = source.indexOf(original, index + 1);
  }
  return best;
}
