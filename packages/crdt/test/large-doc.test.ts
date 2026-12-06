import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Doc } from '@weave/crdt';
import { prng, withDuplicates } from './helpers.js';

const RUNS = Math.max(10, Math.floor(Number(process.env.FC_RUNS ?? 200) / 10));

/** Documents large enough to span many internal blocks (block size is 512). */
const seeded = (length: number, clientId: string): Doc => {
  const doc = new Doc({ clientId });
  doc.insert(0, 'abcdefghij'.repeat(length / 10));
  return doc;
};

describe('large documents (multi-block)', () => {
  it('matches a plain string under random edits across block boundaries', () => {
    const random = prng(1234);
    const doc = seeded(5_000, 'solo');
    let oracle = doc.toString();
    for (let i = 0; i < 2_000; i++) {
      const index = Math.floor(random() * (oracle.length + 1));
      if (random() < 0.6) {
        doc.insert(index, 'XY');
        oracle = oracle.slice(0, index) + 'XY' + oracle.slice(index);
      } else {
        const length = Math.min(3, oracle.length - index);
        doc.delete(index, length);
        oracle = oracle.slice(0, index) + oracle.slice(index + length);
      }
    }
    expect(doc.toString()).toBe(oracle);
    expect(doc.length).toBe(oracle.length);
  });

  it('converges with concurrent edits on a multi-block document', () => {
    fc.assert(
      fc.property(fc.integer(), (seed) => {
        const random = prng(seed);
        const base = seeded(3_000, 'base');
        const state = base.encodeStateAsUpdate();
        const docs = ['p', 'q', 'r'].map((id) => Doc.fromUpdate(state, { clientId: id }));
        const ops = docs.flatMap((doc) =>
          Array.from({ length: 40 }, () => {
            const index = Math.floor(random() * doc.length);
            return random() < 0.7 ? doc.insert(index, 'new') : doc.delete(index, 1);
          }).flat(),
        );
        for (const doc of docs) doc.applyOps(withDuplicates(ops, random));
        const [first, ...rest] = docs as [Doc, ...Doc[]];
        for (const doc of rest) expect(doc.toString()).toBe(first.toString());
      }),
      { numRuns: RUNS },
    );
  });

  it('resolves relative positions anywhere in a multi-block document', () => {
    const doc = seeded(4_000, 'a');
    for (const index of [0, 1, 511, 512, 513, 2_048, 3_999, 4_000]) {
      expect(doc.resolvePosition(doc.relativePosition(index))).toBe(index);
    }
  });
});
