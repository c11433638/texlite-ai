import diff_match_patch from "diff-match-patch";

/** One piece of a suggested edit, in order: kept, removed or added text. */
export interface SuggestionPiece {
  kind: "equal" | "delete" | "insert";
  text: string;
}

/** Word-friendly diff of a suggested edit, suitable for inline display. */
export function suggestionPieces(original: string, replacement: string): SuggestionPiece[] {
  const dmp = new diff_match_patch();
  dmp.Diff_Timeout = 1;
  const diffs = dmp.diff_main(original, replacement);
  dmp.diff_cleanupSemantic(diffs);
  return diffs.map(([operation, text]) => ({
    kind: operation === 0 ? "equal" : operation < 0 ? "delete" : "insert",
    text
  }));
}

/** Characters removed and added (CJK characters count one each). */
export function suggestionCounts(original: string, replacement: string): { deleted: number; inserted: number } {
  let deleted = 0;
  let inserted = 0;
  for (const piece of suggestionPieces(original, replacement)) {
    if (piece.kind === "delete") deleted += [...piece.text].length;
    if (piece.kind === "insert") inserted += [...piece.text].length;
  }
  return { deleted, inserted };
}
