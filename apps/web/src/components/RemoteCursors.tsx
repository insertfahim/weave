import { memo } from 'react';
import type { Segment } from '../editor/decorations';

const highlight = (colors: readonly string[]): string | undefined => {
  const color = colors.at(-1);
  return color ? `color-mix(in srgb, ${color} 28%, transparent)` : undefined;
};

/** Mirror layer: transparent text with peer selections and labelled carets. */
export const RemoteCursors = memo(function RemoteCursors({
  segments,
}: {
  segments: readonly Segment[];
}) {
  return (
    <div className="editor-mirror" aria-hidden="true">
      {segments.map((segment, i) =>
        segment.kind === 'text' ? (
          <span key={i} style={{ background: highlight(segment.highlights) }}>
            {segment.text}
          </span>
        ) : (
          <span
            key={`caret-${segment.cursor.clientId}`}
            className="peer-caret"
            style={{ ['--peer' as string]: segment.cursor.color }}
            data-testid="peer-caret"
          >
            <span className="peer-flag">{segment.cursor.name}</span>
          </span>
        ),
      )}
      {'​'}
    </div>
  );
});
