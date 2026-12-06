import { CrdtError, Doc, decodeUpdate, type StateVector } from '@weave/crdt';
import {
  MAX_PEERS_PER_ROOM,
  toBase64,
  type AwarenessState,
  type HelloMessage,
  type Peer,
  type ServerMessage,
} from '@weave/protocol';
import { ProtocolError } from './errors.js';
import type { Logger } from './logger.js';
import type { Metrics } from './metrics.js';
import type { DocumentStore } from './store/types.js';

/** The room's view of a connected client. */
export interface RoomMember {
  /** `droppable` messages may be skipped when the client is slow (presence). */
  send(message: ServerMessage, droppable?: boolean): void;
  close(code: number, reason: string): void;
}

interface Membership {
  readonly member: RoomMember;
  state: AwarenessState;
}

export interface RoomDeps {
  readonly store: DocumentStore;
  readonly metrics: Metrics;
  readonly logger: Logger;
  readonly snapshotEvery: number;
}

/** Upper bound on ops decoded from a single client update. */
const MAX_OPS_PER_UPDATE = 200_000;
const SERVER_CLIENT_ID = 'server';

const totalOps = (sv: StateVector): number => Object.values(sv).reduce((sum, n) => sum + n, 0);

/**
 * One collaborative document: the authoritative server replica, its members
 * and their presence. All methods are synchronous, so each message is applied
 * atomically with respect to every other message on the event loop.
 */
export class Room {
  private readonly members = new Map<string, Membership>();
  private unsnapshotted = 0;

  private constructor(
    readonly name: string,
    private readonly doc: Doc,
    private readonly deps: RoomDeps,
  ) {}

  /** Rebuilds the document from its snapshot plus the update log. */
  static load(name: string, deps: RoomDeps): Room {
    const stored = deps.store.load(name);
    const doc = new Doc({ clientId: SERVER_CLIENT_ID });
    if (stored.snapshot) doc.applyUpdate(stored.snapshot);
    for (const update of stored.updates) doc.applyUpdate(update);
    const room = new Room(name, doc, deps);
    room.unsnapshotted = stored.updates.length;
    return room;
  }

  get size(): number {
    return this.members.size;
  }

  get text(): string {
    return this.doc.toString();
  }

  /**
   * Adds a member and sends it everything it is missing relative to the state
   * vector it reported. A member reconnecting under the same client id
   * replaces its stale connection.
   */
  join(member: RoomMember, hello: HelloMessage): void {
    const existing = this.members.get(hello.clientId);
    if (existing) existing.member.close(4000, 'replaced by a newer connection');
    else if (this.members.size >= MAX_PEERS_PER_ROOM) {
      throw new ProtocolError('room_full', `room has ${MAX_PEERS_PER_ROOM} members`);
    }
    const missing = this.doc.opsSince(hello.stateVector).length > 0;
    member.send({
      type: 'welcome',
      update: missing ? toBase64(this.doc.encodeStateAsUpdate(hello.stateVector)) : null,
      stateVector: this.doc.stateVector(),
      peers: this.peers(hello.clientId),
    });
    this.members.set(hello.clientId, { member, state: hello.awareness });
    this.broadcast(
      hello.clientId,
      { type: 'awareness', clientId: hello.clientId, state: hello.awareness },
      true,
    );
  }

  /** Removes the member if `member` is still the current connection for `clientId`. */
  leave(clientId: string, member: RoomMember): void {
    if (this.members.get(clientId)?.member !== member) return;
    this.members.delete(clientId);
    this.broadcast(clientId, { type: 'awareness', clientId, state: null }, true);
  }

  /**
   * Applies a client's update. Clients may only author their own operations,
   * which stops one client from forging (and thereby blocking) another's
   * sequence numbers. Only genuinely new operations are persisted and fanned out.
   */
  applyUpdate(clientId: string, bytes: Uint8Array): void {
    const ops = this.decode(bytes);
    const forged = ops.find((op) => op.id.client !== clientId);
    if (forged)
      throw new ProtocolError('forbidden', `cannot author ops for client ${forged.id.client}`);
    const before = this.doc.stateVector();
    try {
      this.doc.applyOps(ops);
    } catch (error) {
      if (error instanceof CrdtError) throw new ProtocolError('invalid_update', error.message);
      throw error;
    }
    if (totalOps(this.doc.stateVector()) === totalOps(before)) return;
    const delta = this.doc.encodeStateAsUpdate(before);
    this.deps.store.appendUpdate(this.name, delta);
    this.deps.metrics.inc('weave_updates_applied_total');
    this.deps.metrics.inc('weave_update_bytes_total', delta.length);
    this.broadcast(clientId, { type: 'update', update: toBase64(delta) });
    if (++this.unsnapshotted >= this.deps.snapshotEvery) this.snapshot();
  }

  setAwareness(clientId: string, state: AwarenessState): void {
    const membership = this.members.get(clientId);
    if (!membership) return;
    membership.state = state;
    this.broadcast(clientId, { type: 'awareness', clientId, state }, true);
  }

  /** Compacts the update log into a snapshot if anything changed since the last one. */
  flush(): void {
    if (this.unsnapshotted > 0) this.snapshot();
  }

  private snapshot(): void {
    this.deps.store.replaceWithSnapshot(this.name, this.doc.encodeStateAsUpdate());
    this.unsnapshotted = 0;
    this.deps.metrics.inc('weave_snapshots_total');
    this.deps.logger.debug('snapshot written', { room: this.name, ...this.doc.stats() });
  }

  private decode(bytes: Uint8Array) {
    try {
      return decodeUpdate(bytes, { maxOps: MAX_OPS_PER_UPDATE });
    } catch (error) {
      if (error instanceof CrdtError) throw new ProtocolError('invalid_update', error.message);
      throw error;
    }
  }

  private peers(exclude: string): Peer[] {
    return [...this.members]
      .filter(([clientId]) => clientId !== exclude)
      .map(([clientId, { state }]) => ({ clientId, state }));
  }

  private broadcast(from: string, message: ServerMessage, droppable = false): void {
    for (const [clientId, { member }] of this.members) {
      if (clientId !== from) member.send(message, droppable);
    }
  }
}
