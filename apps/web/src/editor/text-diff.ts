export interface TextEdit {
  readonly index: number;
  readonly deleteCount: number;
  readonly insert: string;
}

/**
 * Smallest single edit turning `prev` into `next` (common prefix/suffix).
 * `caret` is the cursor position after the edit; it resolves ambiguity when
 * the same character repeats ("aa" -> "aaa"), so the CRDT records the insert
 * where the user actually typed, which matters for concurrent edits nearby.
 */
export const diffText = (prev: string, next: string, caret?: number): TextEdit | null => {
  if (prev === next) return null;
  const growth = Math.max(0, next.length - prev.length);
  let maxPrefix = Math.min(prev.length, next.length);
  if (caret !== undefined) maxPrefix = Math.max(0, Math.min(maxPrefix, caret - growth));
  let start = 0;
  while (start < maxPrefix && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }
  return { index: start, deleteCount: prevEnd - start, insert: next.slice(start, nextEnd) };
};
