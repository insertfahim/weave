import type { Id } from './types.js';

/** Map key for an id; unambiguous because `seq` is numeric and comes last. */
export const idKey = (id: Id): string => `${id.client}:${id.seq}`;

export const idEquals = (a: Id | null, b: Id | null): boolean =>
  a === b || (a !== null && b !== null && a.seq === b.seq && a.client === b.client);

/**
 * Total order used by RGA to place concurrent siblings: higher Lamport first,
 * ties broken by client id. Returns > 0 when `a` should come before `b`.
 */
export const comparePriority = (
  a: { readonly lamport: number; readonly id: Id },
  b: { readonly lamport: number; readonly id: Id },
): number => {
  if (a.lamport !== b.lamport) return a.lamport - b.lamport;
  if (a.id.client === b.id.client) return 0;
  return a.id.client > b.id.client ? 1 : -1;
};

// Available in browsers and Node >= 19; declared locally to keep the package DOM-free.
declare const crypto: { getRandomValues<T extends Uint8Array>(array: T): T };

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Random 10-character base36 client id using the platform CSPRNG. */
export const randomClientId = (): string => {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
};
