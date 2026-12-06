import type { TextChange } from '@weave/crdt';

/**
 * Moves a local caret index through a remote change so the user's cursor
 * stays on the same character. Remote inserts exactly at the caret land
 * after it, so text typed by others never pushes your cursor forward.
 */
export const transformIndex = (index: number, change: TextChange): number => {
  if (change.type === 'insert') return change.index < index ? index + change.text.length : index;
  if (change.index >= index) return index;
  return Math.max(change.index, index - change.length);
};

export const transformIndexAll = (index: number, changes: readonly TextChange[]): number =>
  changes.reduce(transformIndex, index);
