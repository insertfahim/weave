import { describe, expect, it, vi } from 'vitest';
import { CrdtError, Doc, type DocEvent } from '@weave/crdt';

const sync = (a: Doc, b: Doc): void => {
  b.applyUpdate(a.encodeStateAsUpdate(b.stateVector()));
  a.applyUpdate(b.encodeStateAsUpdate(a.stateVector()));
};

describe('Doc local editing', () => {
  it('inserts and deletes text at visible indices', () => {
    const doc = new Doc({ clientId: 'a' });
    doc.insert(0, 'hello world');
    doc.delete(5, 6);
    doc.insert(5, ', there');
    doc.insert(0, '> ');
    expect(doc.toString()).toBe('> hello, there');
    expect(doc.length).toBe(14);
  });

  it('keeps tombstones for deleted characters', () => {
    const doc = new Doc({ clientId: 'a' });
    doc.insert(0, 'abc');
    doc.delete(1, 1);
    expect(doc.stats()).toMatchObject({ visible: 2, tombstones: 1, ops: 4, clients: 1 });
  });

  it('rejects out-of-range indices', () => {
    const doc = new Doc({ clientId: 'a' });
    doc.insert(0, 'ab');
    expect(() => doc.insert(3, 'x')).toThrow(CrdtError);
    expect(() => doc.insert(-1, 'x')).toThrow(CrdtError);
    expect(() => doc.delete(1, 2)).toThrow(CrdtError);
    expect(() => doc.insert(0.5, 'x')).toThrow(CrdtError);
  });

  it('treats empty inserts and deletes as no-ops', () => {
    const doc = new Doc({ clientId: 'a' });
    expect(doc.insert(0, '')).toEqual([]);
    expect(doc.delete(0, 0)).toEqual([]);
    expect(doc.stats().ops).toBe(0);
  });

  it('assigns contiguous per-client sequence numbers across inserts and deletes', () => {
    const doc = new Doc({ clientId: 'a' });
    doc.insert(0, 'ab');
    doc.delete(0, 1);
    expect(doc.stateVector()).toEqual({ a: 3 });
  });
});

describe('Doc events', () => {
  it('emits coalesced local changes', () => {
    const doc = new Doc({ clientId: 'a' });
    const events: DocEvent[] = [];
    doc.observe((e) => events.push(e));
    doc.insert(0, 'hello');
    doc.delete(1, 3);
    expect(events.map((e) => [e.origin, e.changes])).toEqual([
      ['local', [{ type: 'insert', index: 0, text: 'hello' }]],
      ['local', [{ type: 'delete', index: 1, length: 3 }]],
    ]);
  });

  it('emits remote changes that replay the text exactly', () => {
    const a = new Doc({ clientId: 'a' });
    const b = new Doc({ clientId: 'b' });
    a.insert(0, 'collaborative');
    a.delete(0, 2);
    a.insert(11, ' text');
    let mirror = '';
    b.observe(({ changes }) => {
      for (const c of changes) {
        mirror =
          c.type === 'insert'
            ? mirror.slice(0, c.index) + c.text + mirror.slice(c.index)
            : mirror.slice(0, c.index) + mirror.slice(c.index + c.length);
      }
    });
    b.applyUpdate(a.encodeStateAsUpdate());
    expect(mirror).toBe(a.toString());
  });

  it('stops notifying after unsubscribe and skips events for duplicates', () => {
    const a = new Doc({ clientId: 'a' });
    const b = new Doc({ clientId: 'b' });
    const listener = vi.fn();
    const unsubscribe = b.observe(listener);
    a.insert(0, 'x');
    const update = a.encodeStateAsUpdate();
    b.applyUpdate(update);
    b.applyUpdate(update);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    a.insert(1, 'y');
    b.applyUpdate(a.encodeStateAsUpdate(b.stateVector()));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('Doc concurrency', () => {
  it('orders concurrent inserts at the same position deterministically', () => {
    const a = new Doc({ clientId: 'a' });
    const b = new Doc({ clientId: 'b' });
    a.insert(0, 'X');
    b.insert(0, 'Y');
    sync(a, b);
    expect(a.toString()).toBe(b.toString());
    expect(a.toString()).toBe('YX'); // equal Lamport, higher client id wins
  });

  it('does not interleave concurrently typed runs (forward typing)', () => {
    const a = new Doc({ clientId: 'a' });
    const b = new Doc({ clientId: 'b' });
    a.insert(0, 'base ');
    sync(a, b);
    a.insert(5, 'alice');
    b.insert(5, 'bob');
    sync(a, b);
    expect(['base alicebob', 'base bobalice']).toContain(a.toString());
    expect(b.toString()).toBe(a.toString());
  });

  it('converges when one replica deletes text another is editing around', () => {
    const a = new Doc({ clientId: 'a' });
    const b = new Doc({ clientId: 'b' });
    a.insert(0, 'abcdef');
    sync(a, b);
    a.delete(1, 4); // "af"
    b.insert(3, 'XYZ'); // "abcXYZdef"
    sync(a, b);
    expect(a.toString()).toBe('aXYZf');
    expect(b.toString()).toBe('aXYZf');
  });

  it('treats concurrent deletes of the same character as one delete', () => {
    const a = new Doc({ clientId: 'a' });
    const b = new Doc({ clientId: 'b' });
    a.insert(0, 'abc');
    sync(a, b);
    a.delete(1, 1);
    b.delete(1, 1);
    sync(a, b);
    expect(a.toString()).toBe('ac');
    expect(a.stats().tombstones).toBe(1);
    expect(b.toString()).toBe('ac');
  });
});

describe('Doc causal delivery', () => {
  it('buffers ops until their dependencies arrive', () => {
    const a = new Doc({ clientId: 'a' });
    a.insert(0, 'abc');
    const ops = [...a.opsSince()].reverse();
    const b = new Doc({ clientId: 'b' });
    b.applyOps(ops.slice(0, 2));
    expect(b.toString()).toBe('');
    expect(b.stats().pending).toBe(2);
    b.applyOps(ops.slice(2));
    expect(b.toString()).toBe('abc');
    expect(b.stats().pending).toBe(0);
  });

  it('waits for a cross-client dependency', () => {
    const a = new Doc({ clientId: 'a' });
    const b = new Doc({ clientId: 'b' });
    a.insert(0, 'hi');
    sync(a, b);
    b.insert(2, '!');
    const c = new Doc({ clientId: 'c' });
    c.applyOps(b.opsSince({ a: 2 }));
    expect(c.stats().pending).toBe(1);
    c.applyOps(a.opsSince());
    expect(c.toString()).toBe('hi!');
  });

  it('rejects an insert whose lamport does not exceed its origin', () => {
    const a = new Doc({ clientId: 'a' });
    a.insert(0, 'a');
    const b = Doc.fromUpdate(a.encodeStateAsUpdate(), { clientId: 'b' });
    expect(() =>
      b.applyOps([
        {
          kind: 'insert',
          id: { client: 'm', seq: 1 },
          lamport: 1,
          origin: { client: 'a', seq: 1 },
          content: 'x',
        },
      ]),
    ).toThrow(/lamport/);
  });

  it('rejects a delete that targets another delete', () => {
    const a = new Doc({ clientId: 'a' });
    a.insert(0, 'a');
    a.delete(0, 1);
    const b = Doc.fromUpdate(a.encodeStateAsUpdate(), { clientId: 'b' });
    expect(() =>
      b.applyOps([
        {
          kind: 'delete',
          id: { client: 'm', seq: 1 },
          lamport: 9,
          target: { client: 'a', seq: 2 },
        },
      ]),
    ).toThrow(/not an insert/);
  });
});

describe('Doc relative positions', () => {
  it('keeps a cursor attached to its character across remote edits', () => {
    const a = new Doc({ clientId: 'a' });
    const b = new Doc({ clientId: 'b' });
    a.insert(0, 'hello world');
    sync(a, b);
    const cursor = a.relativePosition(6); // before "world"
    b.insert(0, '>>> ');
    b.delete(4, 6); // removes "hello "
    sync(a, b);
    expect(a.toString()).toBe('>>> world');
    expect(a.resolvePosition(cursor)).toBe(4);
  });

  it('resolves start-of-document to 0 and unknown anchors to null', () => {
    const doc = new Doc({ clientId: 'a' });
    doc.insert(0, 'abc');
    expect(doc.resolvePosition(doc.relativePosition(0))).toBe(0);
    expect(doc.resolvePosition({ after: { client: 'zz', seq: 1 } })).toBeNull();
  });
});
