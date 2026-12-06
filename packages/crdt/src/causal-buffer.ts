import { idKey } from './id.js';
import type { Op } from './types.js';

/**
 * Holds operations that arrived before their causal dependencies. Each op is
 * parked under the key of the first dependency it is missing and woken when
 * that dependency is applied, so total work is O(ops) rather than repeatedly
 * rescanning the whole buffer.
 */
export class CausalBuffer {
  private readonly waiting = new Map<string, Op[]>();
  private readonly parked = new Set<string>();

  get size(): number {
    return this.parked.size;
  }

  has(op: Op): boolean {
    return this.parked.has(idKey(op.id));
  }

  park(op: Op, missingKey: string): void {
    const key = idKey(op.id);
    if (this.parked.has(key)) return;
    this.parked.add(key);
    const list = this.waiting.get(missingKey);
    if (list) list.push(op);
    else this.waiting.set(missingKey, [op]);
  }

  /** Removes and returns every op that was waiting for `appliedKey`. */
  release(appliedKey: string): Op[] {
    const list = this.waiting.get(appliedKey);
    if (!list) return [];
    this.waiting.delete(appliedKey);
    for (const op of list) this.parked.delete(idKey(op.id));
    return list;
  }
}
