import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Doc, type Op } from '@weave/crdt';
import { prng, replicas, shuffled, withDuplicates } from './helpers.js';

const RUNS = Number(process.env.FC_RUNS ?? 200);

/**
 * An action is either a local edit on one replica or a partial, out-of-order
 * delivery of already-generated ops to a replica. Positions are fractions so
 * they stay meaningful whatever the document length is when they run.
 */
type Action =
  | {
      readonly type: 'insert';
      readonly replica: number;
      readonly at: number;
      readonly text: string;
    }
  | {
      readonly type: 'delete';
      readonly replica: number;
      readonly at: number;
      readonly length: number;
    }
  | {
      readonly type: 'deliver';
      readonly replica: number;
      readonly fraction: number;
      readonly seed: number;
    };

const actionArb = (replicaCount: number): fc.Arbitrary<Action> => {
  const replica = fc.nat({ max: replicaCount - 1 });
  const at = fc.double({ min: 0, max: 1, noNaN: true });
  return fc.oneof(
    {
      weight: 5,
      arbitrary: fc.record({
        type: fc.constant('insert' as const),
        replica,
        at,
        text: fc.string({ minLength: 1, maxLength: 6 }),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        type: fc.constant('delete' as const),
        replica,
        at,
        length: fc.integer({ min: 1, max: 4 }),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        type: fc.constant('deliver' as const),
        replica,
        fraction: fc.double({ min: 0, max: 1, noNaN: true }),
        seed: fc.integer(),
      }),
    },
  );
};

const scenarioArb = fc.integer({ min: 2, max: 5 }).chain((n) =>
  fc.record({
    replicaCount: fc.constant(n),
    actions: fc.array(actionArb(n), { minLength: 1, maxLength: 60 }),
    seed: fc.integer(),
  }),
);

/** Maps a fraction in [0, 1] to an integer index in [0, max]. */
const scaled = (fraction: number, max: number): number =>
  Math.min(max, Math.floor(fraction * (max + 1)));

const runActions = (docs: Doc[], actions: readonly Action[]): Op[] => {
  const allOps: Op[] = [];
  for (const action of actions) {
    const doc = docs[action.replica] as Doc;
    if (action.type === 'insert') {
      allOps.push(...doc.insert(scaled(action.at, doc.length), action.text));
    } else if (action.type === 'delete') {
      if (doc.length === 0) continue;
      const index = scaled(action.at, doc.length - 1);
      allOps.push(...doc.delete(index, Math.min(action.length, doc.length - index)));
    } else {
      const random = prng(action.seed);
      doc.applyOps(shuffled(allOps, random).filter(() => random() < action.fraction));
    }
  }
  return allOps;
};

const expectConverged = (docs: readonly Doc[]): void => {
  const [first, ...rest] = docs as [Doc, ...Doc[]];
  for (const doc of rest) {
    expect(doc.toString()).toBe(first.toString());
    expect(doc.stateVector()).toEqual(first.stateVector());
  }
  for (const doc of docs) expect(doc.stats().pending).toBe(0);
};

describe('convergence (property-based)', () => {
  it('replicas converge after receiving all ops in any order, with duplicates', () => {
    fc.assert(
      fc.property(scenarioArb, ({ replicaCount, actions, seed }) => {
        const docs = replicas(replicaCount);
        const allOps = runActions(docs, actions);
        const random = prng(seed);
        for (const doc of docs) doc.applyOps(withDuplicates(allOps, random));
        expectConverged(docs);
      }),
      { numRuns: RUNS },
    );
  });

  it('replicas converge through pairwise state-vector delta sync', () => {
    fc.assert(
      fc.property(scenarioArb, ({ replicaCount, actions }) => {
        const docs = replicas(replicaCount);
        runActions(docs, actions);
        // Gossip: each replica pulls a delta from its neighbour, twice around the ring.
        for (let round = 0; round < 2; round++) {
          for (let i = 0; i < docs.length; i++) {
            const from = docs[i] as Doc;
            const to = docs[(i + 1) % docs.length] as Doc;
            to.applyUpdate(from.encodeStateAsUpdate(to.stateVector()));
          }
        }
        expectConverged(docs);
      }),
      { numRuns: RUNS },
    );
  });

  it('a full-state update reproduces the document exactly', () => {
    fc.assert(
      fc.property(scenarioArb, ({ replicaCount, actions }) => {
        const docs = replicas(replicaCount);
        runActions(docs, actions);
        for (const doc of docs) {
          const copy = Doc.fromUpdate(doc.encodeStateAsUpdate(), { clientId: 'copy' });
          expect(copy.toString()).toBe(doc.toString());
          expect(copy.stateVector()).toEqual(doc.stateVector());
        }
      }),
      { numRuns: RUNS },
    );
  });

  it('a single replica behaves exactly like a plain string', () => {
    const edit = fc.oneof(
      fc.record({
        insert: fc.string({ maxLength: 8 }),
        at: fc.double({ min: 0, max: 1, noNaN: true }),
      }),
      fc.record({
        remove: fc.integer({ min: 0, max: 8 }),
        at: fc.double({ min: 0, max: 1, noNaN: true }),
      }),
    );
    fc.assert(
      fc.property(fc.array(edit, { maxLength: 80 }), (edits) => {
        const doc = new Doc({ clientId: 'solo' });
        let oracle = '';
        for (const e of edits) {
          if ('insert' in e) {
            const index = scaled(e.at, oracle.length);
            doc.insert(index, e.insert);
            oracle = oracle.slice(0, index) + e.insert + oracle.slice(index);
          } else {
            const index = scaled(e.at, oracle.length);
            const length = Math.min(e.remove, oracle.length - index);
            doc.delete(index, length);
            oracle = oracle.slice(0, index) + oracle.slice(index + length);
          }
        }
        expect(doc.toString()).toBe(oracle);
      }),
      { numRuns: RUNS },
    );
  });

  it('remote change events replay to the same text on every replica', () => {
    fc.assert(
      fc.property(scenarioArb, ({ replicaCount, actions, seed }) => {
        const docs = replicas(replicaCount);
        const mirrors = docs.map(() => ({ text: '' }));
        docs.forEach((doc, i) =>
          doc.observe(({ changes }) => {
            const mirror = mirrors[i] as { text: string };
            for (const c of changes) {
              const t = mirror.text;
              mirror.text =
                c.type === 'insert'
                  ? t.slice(0, c.index) + c.text + t.slice(c.index)
                  : t.slice(0, c.index) + t.slice(c.index + c.length);
            }
          }),
        );
        const allOps = runActions(docs, actions);
        const random = prng(seed);
        for (const doc of docs) doc.applyOps(withDuplicates(allOps, random));
        docs.forEach((doc, i) => expect(mirrors[i]?.text).toBe(doc.toString()));
      }),
      { numRuns: RUNS },
    );
  });
});
