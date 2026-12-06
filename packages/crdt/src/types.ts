/** Stable identifier of a replica (one editing session). */
export type ClientId = string;

/**
 * Globally unique operation id. `seq` is a per-client counter that starts at 1
 * and increases by exactly one for every operation (insert or delete) the
 * client generates, which is what makes state vectors work.
 */
export interface Id {
  readonly client: ClientId;
  readonly seq: number;
}

/**
 * Inserts a single UTF-16 code unit after `origin` (or at the start when
 * `origin` is null). `lamport` orders concurrent siblings. An empty `content`
 * marks a tombstone whose content was garbage-collected before transmission.
 */
export interface InsertOp {
  readonly kind: 'insert';
  readonly id: Id;
  readonly lamport: number;
  readonly origin: Id | null;
  readonly content: string;
}

/** Marks the element inserted by `target` as deleted (a tombstone). */
export interface DeleteOp {
  readonly kind: 'delete';
  readonly id: Id;
  readonly lamport: number;
  readonly target: Id;
}

export type Op = InsertOp | DeleteOp;

/** Highest contiguous `seq` applied per client (a version vector). */
export type StateVector = Readonly<Record<ClientId, number>>;

/** A change to the visible text, expressed in visible (tombstone-free) indices. */
export type TextChange =
  | { readonly type: 'insert'; readonly index: number; readonly text: string }
  | { readonly type: 'delete'; readonly index: number; readonly length: number };

export type ChangeOrigin = 'local' | 'remote';

export interface DocEvent {
  readonly origin: ChangeOrigin;
  /** Operations that were integrated, in application order. */
  readonly ops: readonly Op[];
  /** Visible text changes, coalesced, to be applied in order. */
  readonly changes: readonly TextChange[];
}

/**
 * A cursor anchored to an element instead of an index, so it survives
 * concurrent edits. `after: null` means "start of document".
 */
export interface RelativePosition {
  readonly after: Id | null;
}

export interface DocStats {
  readonly visible: number;
  readonly tombstones: number;
  readonly pending: number;
  readonly clients: number;
  readonly ops: number;
  readonly lamport: number;
}
