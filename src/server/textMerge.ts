import diff_match_patch from "diff-match-patch";

/** A replacement of base[start, end) with `text`, in base coordinates. */
export interface TextHunk {
  start: number;
  end: number;
  text: string;
}

/** A replacement in the coordinates of the text it is applied to. */
export interface TextOperation {
  start: number;
  deleteLength: number;
  insert: string;
}

export interface ThreeWayMergeResult {
  merged: string;
  /** Operations that turn `ours` into `merged`, in ascending order of position. */
  operations: TextOperation[];
  /** Hunks of `theirs` that were skipped because `ours` changed the same region. */
  conflicts: number;
}

const DIFF_TIMEOUT_SECONDS = 2;

function differ(): diff_match_patch {
  const dmp = new diff_match_patch();
  dmp.Diff_Timeout = DIFF_TIMEOUT_SECONDS;
  return dmp;
}

/**
 * Describe `after` as a list of non-overlapping replacements of `before`.
 * Semantic cleanup keeps hunks on word/line boundaries, so an external edit to
 * two distant paragraphs becomes two small replacements instead of one large
 * one that would disturb every cursor in between.
 */
export function textHunks(before: string, after: string): TextHunk[] {
  if (before === after) return [];
  const dmp = differ();
  const diffs = dmp.diff_main(before, after, true);
  dmp.diff_cleanupSemantic(diffs);
  const hunks: TextHunk[] = [];
  let offset = 0;
  let current: TextHunk | null = null;
  for (const [operation, value] of diffs) {
    if (operation === 0) {
      if (current) hunks.push(current);
      current = null;
      offset += value.length;
    } else if (operation === -1) {
      current ??= { start: offset, end: offset, text: "" };
      offset += value.length;
      current.end = offset;
    } else {
      current ??= { start: offset, end: offset, text: "" };
      current.text += value;
    }
  }
  if (current) hunks.push(current);
  return hunks;
}

/** Number of characters touched by the change from `before` to `after`. */
export function changeDistance(before: string, after: string): number {
  let distance = 0;
  for (const hunk of textHunks(before, after)) distance += (hunk.end - hunk.start) + hunk.text.length;
  return distance;
}

function overlaps(left: TextHunk, right: TextHunk): boolean {
  const leftInsert = left.start === left.end;
  const rightInsert = right.start === right.end;
  // Two insertions at the same point can both be kept.
  if (leftInsert && rightInsert) return false;
  if (leftInsert) return right.start < left.start && left.start < right.end;
  if (rightInsert) return left.start < right.start && right.start < left.end;
  return left.start < right.end && right.start < left.end;
}

/**
 * Apply the change base → theirs on top of ours. Regions that only one side
 * changed are taken from that side; when both sides changed the same region,
 * ours (the live editor) is kept and the region is counted as a conflict.
 */
export function mergeThreeWay(base: string, ours: string, theirs: string): ThreeWayMergeResult {
  const theirHunks = textHunks(base, theirs);
  const ourHunks = ours === base ? [] : textHunks(base, ours);
  const operations: TextOperation[] = [];
  let conflicts = 0;
  for (const hunk of theirHunks) {
    const clash = ourHunks.find((candidate) => overlaps(hunk, candidate));
    if (clash) {
      // The same change made on both sides is already present in ours.
      if (!(clash.start === hunk.start && clash.end === hunk.end && clash.text === hunk.text)) conflicts += 1;
      continue;
    }
    let shift = 0;
    for (const candidate of ourHunks) {
      if (candidate.end <= hunk.start) shift += candidate.text.length - (candidate.end - candidate.start);
    }
    operations.push({ start: hunk.start + shift, deleteLength: hunk.end - hunk.start, insert: hunk.text });
  }
  operations.sort((left, right) => left.start - right.start);
  let merged = "";
  let cursor = 0;
  for (const operation of operations) {
    merged += ours.slice(cursor, operation.start) + operation.insert;
    cursor = operation.start + operation.deleteLength;
  }
  merged += ours.slice(cursor);
  return { merged, operations, conflicts };
}
