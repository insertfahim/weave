import type { TextChange } from './types.js';

/**
 * Appends a change, merging it into the previous one when they are adjacent
 * (typing forwards, or deleting forwards/backwards). Keeps editor bindings
 * from replaying one change per character.
 */
export const appendChange = (changes: TextChange[], change: TextChange): void => {
  const last = changes.at(-1);
  if (last?.type === 'insert' && change.type === 'insert') {
    if (change.index === last.index + last.text.length) {
      changes[changes.length - 1] = { ...last, text: last.text + change.text };
      return;
    }
  }
  if (last?.type === 'delete' && change.type === 'delete') {
    if (change.index === last.index) {
      changes[changes.length - 1] = { ...last, length: last.length + change.length };
      return;
    }
    if (change.index + change.length === last.index) {
      changes[changes.length - 1] = { ...change, length: last.length + change.length };
      return;
    }
  }
  changes.push(change);
};
