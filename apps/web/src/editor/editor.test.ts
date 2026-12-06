import { describe, expect, it } from 'vitest';
import { buildSegments } from './decorations';
import { diffText } from './text-diff';
import { transformIndex, transformIndexAll } from './transform';

describe('diffText', () => {
  it.each([
    ['insert in middle', 'helo', 'hello', 4, { index: 3, deleteCount: 0, insert: 'l' }],
    ['append', 'abc', 'abcd', 4, { index: 3, deleteCount: 0, insert: 'd' }],
    ['delete', 'abcd', 'abd', 2, { index: 2, deleteCount: 1, insert: '' }],
    [
      'replace selection',
      'hello world',
      'hello there',
      11,
      { index: 6, deleteCount: 5, insert: 'there' },
    ],
    ['paste over all', 'abc', 'xyz', 3, { index: 0, deleteCount: 3, insert: 'xyz' }],
  ])('%s', (_, prev, next, caret, expected) => {
    expect(diffText(prev, next, caret)).toEqual(expected);
  });

  it('uses the caret to place an insert among repeated characters', () => {
    expect(diffText('aa', 'aaa', 1)).toEqual({ index: 0, deleteCount: 0, insert: 'a' });
    expect(diffText('aa', 'aaa', 3)).toEqual({ index: 2, deleteCount: 0, insert: 'a' });
  });

  it('returns null when nothing changed', () => {
    expect(diffText('same', 'same')).toBeNull();
  });
});

describe('transformIndex', () => {
  it('shifts the caret for inserts before it but not at it', () => {
    expect(transformIndex(5, { type: 'insert', index: 2, text: 'abc' })).toBe(8);
    expect(transformIndex(5, { type: 'insert', index: 5, text: 'abc' })).toBe(5);
    expect(transformIndex(5, { type: 'insert', index: 7, text: 'abc' })).toBe(5);
  });

  it('handles deletes before, around and after the caret', () => {
    expect(transformIndex(5, { type: 'delete', index: 1, length: 2 })).toBe(3);
    expect(transformIndex(5, { type: 'delete', index: 3, length: 5 })).toBe(3);
    expect(transformIndex(5, { type: 'delete', index: 5, length: 2 })).toBe(5);
  });

  it('composes a list of changes in order', () => {
    const changes = [
      { type: 'insert', index: 0, text: 'xx' },
      { type: 'delete', index: 0, length: 1 },
    ] as const;
    expect(transformIndexAll(3, changes)).toBe(4);
  });
});

describe('buildSegments', () => {
  const peer = (anchor: number, head: number, color = '#f00') => ({
    clientId: color,
    name: color,
    color,
    anchor,
    head,
  });

  it('places a caret and splits highlighted text', () => {
    const segments = buildSegments('hello world', [peer(0, 5)]);
    expect(segments).toEqual([
      { kind: 'text', text: 'hello', highlights: ['#f00'] },
      { kind: 'caret', cursor: peer(0, 5) },
      { kind: 'text', text: ' world', highlights: [] },
    ]);
  });

  it('clamps out-of-range positions and supports overlapping peers', () => {
    const segments = buildSegments('abc', [peer(1, 99, '#f00'), peer(0, 2, '#0f0')]);
    const text = segments
      .filter((s) => s.kind === 'text')
      .map((s) => s.text)
      .join('');
    expect(text).toBe('abc');
    expect(segments.filter((s) => s.kind === 'caret')).toHaveLength(2);
  });
});
