export interface PeerCursor {
  readonly clientId: string;
  readonly name: string;
  readonly color: string;
  readonly anchor: number;
  readonly head: number;
}

export type Segment =
  | { readonly kind: 'text'; readonly text: string; readonly highlights: readonly string[] }
  | { readonly kind: 'caret'; readonly cursor: PeerCursor };

/**
 * Splits `text` into runs annotated with which peers' selections cover them,
 * plus zero-width caret markers. Rendering these in a mirror element laid
 * over the textarea draws remote selections and cursors in place.
 */
export const buildSegments = (text: string, cursors: readonly PeerCursor[]): Segment[] => {
  const clamp = (n: number): number => Math.max(0, Math.min(text.length, n));
  const ranges = cursors.map((c) => ({
    cursor: c,
    from: clamp(Math.min(c.anchor, c.head)),
    to: clamp(Math.max(c.anchor, c.head)),
    head: clamp(c.head),
  }));
  const boundaries = new Set<number>([0, text.length]);
  for (const r of ranges) boundaries.add(r.from).add(r.to).add(r.head);
  const points = [...boundaries].sort((a, b) => a - b);
  const segments: Segment[] = [];
  for (let i = 0; i < points.length; i++) {
    const at = points[i] as number;
    for (const r of ranges) if (r.head === at) segments.push({ kind: 'caret', cursor: r.cursor });
    const end = points[i + 1];
    if (end === undefined || end === at) continue;
    const highlights = ranges.filter((r) => r.from <= at && r.to >= end).map((r) => r.cursor.color);
    segments.push({ kind: 'text', text: text.slice(at, end), highlights });
  }
  return segments;
};
