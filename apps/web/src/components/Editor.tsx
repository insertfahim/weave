import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Doc } from '@weave/crdt';
import type { SyncClient } from '@weave/client';
import type { AwarenessState } from '@weave/protocol';
import { buildSegments, type PeerCursor } from '../editor/decorations';
import { diffText } from '../editor/text-diff';
import { transformIndexAll } from '../editor/transform';
import { RemoteCursors } from './RemoteCursors';

interface EditorProps {
  readonly doc: Doc;
  readonly client: SyncClient | null;
  readonly peers: ReadonlyMap<string, AwarenessState>;
}

const autosize = (textarea: HTMLTextAreaElement): void => {
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight}px`;
};

/**
 * Plain-text editor bound to the CRDT. Local input is diffed against the last
 * synced value and turned into CRDT inserts/deletes; remote changes rewrite
 * the textarea and carry the caret through them. Remote cursors are drawn by
 * a mirror layer with identical typography laid over the textarea.
 */
export function Editor({ doc, client, peers }: EditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const synced = useRef('');
  const composing = useRef(false);
  const [text, setText] = useState('');

  const broadcastSelection = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea || !client || document.activeElement !== textarea) return;
    const { selectionStart, selectionEnd, selectionDirection } = textarea;
    const backward = selectionDirection === 'backward';
    client.setSelection({
      anchor: doc.relativePosition(backward ? selectionEnd : selectionStart),
      head: doc.relativePosition(backward ? selectionStart : selectionEnd),
    });
  }, [client, doc]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const initial = doc.toString();
    textarea.value = synced.current = initial;
    setText(initial);
    autosize(textarea);
    return doc.observe((event) => {
      if (event.origin === 'local') return;
      const { selectionStart, selectionEnd, selectionDirection } = textarea;
      const next = doc.toString();
      textarea.value = synced.current = next;
      textarea.setSelectionRange(
        transformIndexAll(selectionStart, event.changes),
        transformIndexAll(selectionEnd, event.changes),
        selectionDirection,
      );
      autosize(textarea);
      setText(next);
    });
  }, [doc]);

  useEffect(() => {
    const onSelectionChange = (): void => broadcastSelection();
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, [broadcastSelection]);

  const applyLocalInput = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea || composing.current) return;
    const edit = diffText(synced.current, textarea.value, textarea.selectionEnd);
    if (edit) {
      if (edit.deleteCount > 0) doc.delete(edit.index, edit.deleteCount);
      if (edit.insert) doc.insert(edit.index, edit.insert);
    }
    synced.current = textarea.value;
    autosize(textarea);
    setText(textarea.value);
    broadcastSelection();
  }, [doc, broadcastSelection]);

  const cursors = useMemo<PeerCursor[]>(() => {
    void text; // positions must be re-resolved whenever the text changes
    const result: PeerCursor[] = [];
    for (const [clientId, state] of peers) {
      if (!state.selection) continue;
      const anchor = doc.resolvePosition(state.selection.anchor);
      const head = doc.resolvePosition(state.selection.head);
      if (anchor === null || head === null) continue;
      result.push({ clientId, name: state.user.name, color: state.user.color, anchor, head });
    }
    return result;
  }, [doc, peers, text]);

  const segments = useMemo(() => buildSegments(text, cursors), [text, cursors]);

  return (
    <div className="editor">
      <textarea
        ref={textareaRef}
        className="editor-input"
        spellCheck={false}
        aria-label="Shared document"
        placeholder="Start typing… then open this room in a second window to collaborate."
        onInput={applyLocalInput}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => {
          composing.current = false;
          applyLocalInput();
        }}
        data-testid="editor"
      />
      <RemoteCursors segments={segments} />
    </div>
  );
}
