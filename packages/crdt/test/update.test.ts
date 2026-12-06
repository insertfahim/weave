import { describe, expect, it } from 'vitest';
import { CrdtError, Doc, decodeUpdate, encodeOps } from '@weave/crdt';

describe('binary update encoding', () => {
  it('round-trips ops through encode/decode', () => {
    const a = new Doc({ clientId: 'alice' });
    a.insert(0, 'hello');
    a.delete(1, 2);
    a.insert(3, 'p!');
    const ops = a.opsSince();
    expect(decodeUpdate(encodeOps(ops))).toEqual(ops);
  });

  it('packs a typed run into a few bytes per character', () => {
    const doc = new Doc({ clientId: 'alice' });
    const text = 'x'.repeat(1000);
    doc.insert(0, text);
    const bytes = doc.encodeStateAsUpdate();
    // header + one run: content dominates at 1 byte per ASCII character.
    expect(bytes.length).toBeLessThan(text.length + 32);
  });

  it('omits content of deleted characters but keeps their identity', () => {
    const doc = new Doc({ clientId: 'alice' });
    doc.insert(0, 'secret text');
    doc.delete(0, 7);
    const bytes = doc.encodeStateAsUpdate();
    const ascii = new TextDecoder().decode(bytes);
    expect(ascii).not.toContain('secret');
    const copy = Doc.fromUpdate(bytes, { clientId: 'bob' });
    expect(copy.toString()).toBe('text');
    expect(copy.stats().tombstones).toBe(7);
  });

  it('round-trips lone surrogates and non-BMP characters', () => {
    const doc = new Doc({ clientId: 'alice' });
    doc.insert(0, 'a😀b\uD800');
    const copy = Doc.fromUpdate(doc.encodeStateAsUpdate(), { clientId: 'bob' });
    expect(copy.toString()).toBe('a😀b\uD800');
  });

  it('encodes only the delta for a given state vector', () => {
    const a = new Doc({ clientId: 'alice' });
    a.insert(0, 'x'.repeat(500));
    const b = Doc.fromUpdate(a.encodeStateAsUpdate(), { clientId: 'bob' });
    a.insert(500, 'y');
    const delta = a.encodeStateAsUpdate(b.stateVector());
    expect(delta.length).toBeLessThan(32);
    b.applyUpdate(delta);
    expect(b.toString()).toBe(a.toString());
  });

  it.each([
    ['empty input', new Uint8Array([])],
    ['wrong magic', new Uint8Array([0x00, 1, 0, 0])],
    ['unknown version', new Uint8Array([0x57, 9, 0, 0])],
    ['truncated', new Uint8Array([0x57, 1, 1, 5, 97])],
    ['trailing bytes', new Uint8Array([0x57, 1, 0, 0, 0])],
    ['unknown client index', new Uint8Array([0x57, 1, 0, 1, 0, 3, 1, 1, 0, 1, 1, 97])],
    ['unknown tag', new Uint8Array([0x57, 1, 1, 1, 97, 1, 7, 0, 1, 1])],
    ['zero seq', new Uint8Array([0x57, 1, 1, 1, 97, 1, 0, 0, 0, 1, 0, 1, 1, 97])],
  ])('rejects malformed input: %s', (_, bytes) => {
    expect(() => decodeUpdate(bytes)).toThrow(CrdtError);
  });

  it('caps how many ops a small update may expand into', () => {
    const doc = new Doc({ clientId: 'alice' });
    doc.insert(0, 'abcdef');
    doc.delete(0, 6);
    const bytes = doc.encodeStateAsUpdate();
    expect(() => decodeUpdate(bytes, { maxOps: 5 })).toThrow(/exceeds 5/);
  });
});
