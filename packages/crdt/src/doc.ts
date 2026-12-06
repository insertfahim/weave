import { CausalBuffer } from './causal-buffer.js';
import { appendChange } from './changes.js';
import { CrdtError } from './errors.js';
import { comparePriority, idKey, randomClientId } from './id.js';
import { decodeUpdate, encodeOps, type DecodeOptions } from './update.js';
import type {
  ChangeOrigin,
  ClientId,
  DeleteOp,
  DocEvent,
  DocStats,
  Id,
  InsertOp,
  Op,
  RelativePosition,
  StateVector,
  TextChange,
} from './types.js';

/**
 * One element of the sequence. Items are kept in document order including
 * tombstones. `deleted` is the only field that ever changes after creation;
 * mutating it in place (rather than copying arrays) keeps edits cheap.
 */
interface Item {
  readonly id: Id;
  readonly lamport: number;
  readonly origin: Id | null;
  readonly content: string;
  deleted: boolean;
}

export type DocListener = (event: DocEvent) => void;

export interface DocOptions {
  readonly clientId?: ClientId;
}

type ApplyResult = { readonly status: 'applied' | 'duplicate' } | { readonly missing: string };

/**
 * A replicated text document implemented as an RGA (Replicated Growable Array).
 *
 * - Every element remembers the element it was inserted after (its origin).
 * - Concurrent inserts after the same origin are ordered by (Lamport, client),
 *   higher first, which every replica computes identically.
 * - Deletes leave tombstones so later operations can still reference them.
 * - Per-client sequence numbers give a state vector for delta sync, and
 *   operations whose dependencies are missing wait in a causal buffer.
 */
export class Doc {
  readonly clientId: ClientId;
  private readonly items: Item[] = [];
  private readonly itemsById = new Map<string, Item>();
  private readonly log = new Map<ClientId, Op[]>();
  private readonly buffer = new CausalBuffer();
  private readonly listeners = new Set<DocListener>();
  private lamport = 0;
  private visibleLength = 0;

  constructor(options: DocOptions = {}) {
    this.clientId = options.clientId ?? randomClientId();
  }

  static fromUpdate(update: Uint8Array, options: DocOptions = {}): Doc {
    const doc = new Doc(options);
    doc.applyUpdate(update);
    return doc;
  }

  get length(): number {
    return this.visibleLength;
  }

  toString(): string {
    let out = '';
    for (const item of this.items) if (!item.deleted) out += item.content;
    return out;
  }

  /** Inserts `text` so that it starts at visible `index`. Returns the generated ops. */
  insert(index: number, text: string): readonly Op[] {
    this.assertIndex(index, this.visibleLength);
    if (text.length === 0) return [];
    let origin = index === 0 ? null : this.visibleItemAt(index - 1).id;
    const ops: InsertOp[] = [];
    const changes: TextChange[] = [];
    for (let i = 0; i < text.length; i++) {
      const op: InsertOp = {
        kind: 'insert',
        id: this.nextId(),
        lamport: ++this.lamport,
        origin,
        content: text.charAt(i),
      };
      this.integrate(op, changes);
      ops.push(op);
      origin = op.id;
    }
    this.emit('local', ops, changes);
    return ops;
  }

  /** Deletes `length` visible characters starting at `index`. Returns the generated ops. */
  delete(index: number, length: number): readonly Op[] {
    this.assertIndex(index, this.visibleLength);
    this.assertIndex(index + length, this.visibleLength);
    if (length <= 0) return [];
    const targets = this.visibleItemsInRange(index, length);
    const ops: DeleteOp[] = [];
    const changes: TextChange[] = [];
    for (const target of targets) {
      const op: DeleteOp = {
        kind: 'delete',
        id: this.nextId(),
        lamport: ++this.lamport,
        target: target.id,
      };
      this.integrate(op, changes);
      ops.push(op);
    }
    this.emit('local', ops, changes);
    return ops;
  }

  /** Decodes and applies a binary update from another replica. */
  applyUpdate(update: Uint8Array, options?: DecodeOptions): void {
    this.applyOps(decodeUpdate(update, options));
  }

  /**
   * Applies remote ops in any order, tolerating duplicates. Ops whose causal
   * dependencies are missing are buffered until those arrive. Throws
   * CrdtError on a semantically invalid op; ops before it stay applied.
   */
  applyOps(ops: readonly Op[]): void {
    const applied: Op[] = [];
    const changes: TextChange[] = [];
    try {
      for (const op of ops) this.deliver(op, applied, changes);
    } finally {
      this.emit('remote', applied, changes);
    }
  }

  /** Highest contiguous seq applied per client. */
  stateVector(): StateVector {
    const vector: Record<ClientId, number> = {};
    for (const [client, ops] of this.log) vector[client] = ops.length;
    return vector;
  }

  /** All applied ops the holder of `since` is missing, in causal (Lamport) order. */
  opsSince(since: StateVector = {}): Op[] {
    const ops: Op[] = [];
    for (const [client, clientOps] of this.log) {
      const known = since[client] ?? 0;
      for (let i = Math.max(known, 0); i < clientOps.length; i++) ops.push(clientOps[i] as Op);
    }
    return ops.sort((a, b) => a.lamport - b.lamport || (a.id.client < b.id.client ? -1 : 1));
  }

  /** Encodes the delta a replica with state vector `since` needs (the full state by default). */
  encodeStateAsUpdate(since: StateVector = {}): Uint8Array {
    return encodeOps(this.opsSince(since), (id) => this.itemsById.get(idKey(id))?.deleted ?? false);
  }

  /** Captures `index` as a position that moves with concurrent edits. */
  relativePosition(index: number): RelativePosition {
    this.assertIndex(index, this.visibleLength);
    return { after: index === 0 ? null : this.visibleItemAt(index - 1).id };
  }

  /** Resolves a relative position to the current visible index. */
  resolvePosition(position: RelativePosition): number {
    if (position.after === null) return 0;
    const item = this.itemsById.get(idKey(position.after));
    if (!item) return 0;
    const at = this.items.indexOf(item);
    return this.visibleCountBefore(at) + (item.deleted ? 0 : 1);
  }

  observe(listener: DocListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  stats(): DocStats {
    let ops = 0;
    for (const clientOps of this.log.values()) ops += clientOps.length;
    return {
      visible: this.visibleLength,
      tombstones: this.items.length - this.visibleLength,
      pending: this.buffer.size,
      clients: this.log.size,
      ops,
      lamport: this.lamport,
    };
  }

  private deliver(op: Op, applied: Op[], changes: TextChange[]): void {
    const queue: Op[] = [op];
    while (queue.length > 0) {
      const next = queue.pop() as Op;
      const result = this.tryApply(next, changes);
      if ('missing' in result) {
        this.buffer.park(next, result.missing);
      } else if (result.status === 'applied') {
        applied.push(next);
        queue.push(...this.buffer.release(idKey(next.id)));
      }
    }
  }

  private tryApply(op: Op, changes: TextChange[]): ApplyResult {
    const known = this.log.get(op.id.client)?.length ?? 0;
    if (op.id.seq <= known) return { status: 'duplicate' };
    if (op.id.seq > known + 1)
      return { missing: idKey({ client: op.id.client, seq: op.id.seq - 1 }) };
    const dependency = op.kind === 'insert' ? op.origin : op.target;
    if (dependency !== null) {
      const missing = this.checkDependency(dependency);
      if (missing !== null) return { missing };
    }
    this.validate(op);
    this.lamport = Math.max(this.lamport, op.lamport);
    this.integrate(op, changes);
    return { status: 'applied' };
  }

  /** Returns the key to wait on, or null if the dependency is present. */
  private checkDependency(dependency: Id): string | null {
    const key = idKey(dependency);
    if (this.itemsById.has(key)) return null;
    const known = this.log.get(dependency.client)?.length ?? 0;
    if (dependency.seq <= known) throw new CrdtError(`dependency ${key} is not an insert`);
    return key;
  }

  private validate(op: Op): void {
    if (op.kind === 'delete') return;
    if (op.content.length > 1) throw new CrdtError('insert content must be one code unit');
    const origin = op.origin && this.itemsById.get(idKey(op.origin));
    if (origin && op.lamport <= origin.lamport) {
      throw new CrdtError(`insert ${idKey(op.id)} has lamport <= its origin`);
    }
  }

  private integrate(op: Op, changes: TextChange[]): void {
    const clientOps = this.log.get(op.id.client);
    if (clientOps) clientOps.push(op);
    else this.log.set(op.id.client, [op]);
    if (op.kind === 'insert') this.integrateInsert(op, changes);
    else this.integrateDelete(op, changes);
  }

  /**
   * RGA placement: start right after the origin and skip every element that
   * outranks the new one. Elements that outrank it are either concurrent
   * siblings with higher priority or their descendants (whose Lamport values
   * are larger still), so the first lower-priority element marks the spot.
   */
  private integrateInsert(op: InsertOp, changes: TextChange[]): void {
    let position = op.origin === null ? 0 : this.positionOf(op.origin) + 1;
    while (position < this.items.length) {
      const current = this.items[position] as Item;
      if (comparePriority(current, op) <= 0) break;
      position++;
    }
    const deleted = op.content === '';
    const item: Item = {
      id: op.id,
      lamport: op.lamport,
      origin: op.origin,
      content: op.content,
      deleted,
    };
    this.items.splice(position, 0, item);
    this.itemsById.set(idKey(op.id), item);
    if (deleted) return;
    this.visibleLength++;
    appendChange(changes, {
      type: 'insert',
      index: this.visibleCountBefore(position),
      text: op.content,
    });
  }

  private integrateDelete(op: DeleteOp, changes: TextChange[]): void {
    const item = this.itemsById.get(idKey(op.target));
    if (!item || item.deleted) return;
    const index = this.visibleCountBefore(this.items.indexOf(item));
    item.deleted = true;
    this.visibleLength--;
    appendChange(changes, { type: 'delete', index, length: 1 });
  }

  private positionOf(id: Id): number {
    const item = this.itemsById.get(idKey(id));
    if (!item) throw new CrdtError(`unknown element ${idKey(id)}`);
    return this.items.indexOf(item);
  }

  private visibleCountBefore(position: number): number {
    let count = 0;
    for (let i = 0; i < position; i++) if (!(this.items[i] as Item).deleted) count++;
    return count;
  }

  private visibleItemAt(index: number): Item {
    let seen = 0;
    for (const item of this.items) {
      if (item.deleted) continue;
      if (seen === index) return item;
      seen++;
    }
    throw new CrdtError(`index ${index} out of range`);
  }

  private visibleItemsInRange(index: number, length: number): Item[] {
    const result: Item[] = [];
    let seen = 0;
    for (const item of this.items) {
      if (item.deleted) continue;
      if (seen >= index + length) break;
      if (seen >= index) result.push(item);
      seen++;
    }
    return result;
  }

  private nextId(): Id {
    return { client: this.clientId, seq: (this.log.get(this.clientId)?.length ?? 0) + 1 };
  }

  private assertIndex(index: number, max: number): void {
    if (!Number.isInteger(index) || index < 0 || index > max) {
      throw new CrdtError(`index ${index} out of range [0, ${max}]`);
    }
  }

  private emit(origin: ChangeOrigin, ops: readonly Op[], changes: readonly TextChange[]): void {
    if (ops.length === 0) return;
    const event: DocEvent = { origin, ops, changes };
    for (const listener of this.listeners) listener(event);
  }
}
