import { Doc, type Op } from '@weave/crdt';

/** Deterministic PRNG (mulberry32) so failing cases replay from the fast-check seed. */
export const prng = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const shuffled = <T>(items: readonly T[], random: () => number): T[] => {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
  }
  return copy;
};

/** Every op plus a random sample of duplicates, in random order. */
export const withDuplicates = (ops: readonly Op[], random: () => number): Op[] => {
  const extra = ops.filter(() => random() < 0.3);
  return shuffled([...ops, ...extra], random);
};

export const replicas = (count: number): Doc[] =>
  Array.from({ length: count }, (_, i) => new Doc({ clientId: `r${i}` }));
