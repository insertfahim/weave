import { encodeOps, type Doc, type DocEvent } from '@weave/crdt';
import {
  PROTOCOL_VERSION,
  fromBase64,
  serverMessageSchema,
  toBase64,
  type AwarenessState,
  type ClientMessage,
  type ErrorCode,
  type Selection,
  type ServerMessage,
  type User,
} from '@weave/protocol';
import { backoffDelay, type BackoffOptions } from './backoff.js';
import { Emitter } from './emitter.js';

/** The subset of the WHATWG WebSocket API used here (browsers and Node >= 22). */
export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'offline';

export interface SyncClientEvents extends Record<string, unknown> {
  status: ConnectionStatus;
  peers: ReadonlyMap<string, AwarenessState>;
  synced: undefined;
  error: { readonly code: ErrorCode | 'invalid_message'; readonly message: string };
}

export interface SyncClientOptions {
  readonly url: string;
  readonly room: string;
  readonly doc: Doc;
  readonly user: User;
  readonly createSocket?: WebSocketFactory;
  readonly backoff?: BackoffOptions;
  /** Coalescing window for presence updates. */
  readonly awarenessThrottleMs?: number;
}

const OPEN = 1;
// The DOM types model handlers with `this` and full event classes; the shape
// used here is a structural subset, so the platform socket is narrowed to it.
const defaultSocket: WebSocketFactory = (url) => new WebSocket(url) as unknown as WebSocketLike;

/**
 * Keeps a Doc in sync with a room on the server.
 *
 * Sync protocol: on (re)connect the client sends its state vector; the server
 * replies with exactly the ops the client lacks plus its own state vector, and
 * the client answers with the ops the server lacks. After that, local ops are
 * streamed as they happen. Because the CRDT tolerates duplicates and any
 * delivery order, a dropped connection never needs more than this handshake.
 */
export class SyncClient extends Emitter<SyncClientEvents> {
  private socket: WebSocketLike | null = null;
  private statusValue: ConnectionStatus = 'disconnected';
  private offline = false;
  private destroyed = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  private local: AwarenessState;
  private readonly peerStates = new Map<string, AwarenessState>();
  private readonly unobserve: () => void;
  private readonly createSocket: WebSocketFactory;
  private readonly backoff: BackoffOptions;

  constructor(private readonly options: SyncClientOptions) {
    super();
    this.local = { user: options.user, selection: null };
    this.createSocket = options.createSocket ?? defaultSocket;
    this.backoff = options.backoff ?? { minDelayMs: 250, maxDelayMs: 10_000 };
    this.unobserve = options.doc.observe((event) => this.onDocEvent(event));
  }

  get status(): ConnectionStatus {
    return this.statusValue;
  }

  get peers(): ReadonlyMap<string, AwarenessState> {
    return this.peerStates;
  }

  get isOffline(): boolean {
    return this.offline;
  }

  connect(): void {
    if (this.destroyed || this.offline || this.socket) return;
    this.setStatus('connecting');
    const socket = this.createSocket(this.options.url);
    this.socket = socket;
    socket.onopen = () => this.sendHello();
    socket.onmessage = (event) => this.onMessage(event.data);
    socket.onclose = () => this.onClose(socket);
    socket.onerror = () => undefined; // onclose always follows and handles recovery
  }

  /** Simulates losing the network: edits keep working locally and merge on reconnect. */
  setOffline(offline: boolean): void {
    if (offline === this.offline) return;
    this.offline = offline;
    if (offline) {
      this.clearReconnect();
      this.dropSocket();
      this.setStatus('offline');
    } else {
      this.attempt = 0;
      this.connect();
    }
  }

  setSelection(selection: Selection | null): void {
    this.updateLocal({ ...this.local, selection });
  }

  setUser(user: User): void {
    this.updateLocal({ ...this.local, user });
  }

  destroy(): void {
    this.destroyed = true;
    this.unobserve();
    this.clearReconnect();
    if (this.awarenessTimer) clearTimeout(this.awarenessTimer);
    this.dropSocket();
    this.setStatus('disconnected');
  }

  private sendHello(): void {
    this.send({
      type: 'hello',
      version: PROTOCOL_VERSION,
      room: this.options.room,
      clientId: this.options.doc.clientId,
      stateVector: this.options.doc.stateVector(),
      awareness: this.local,
    });
  }

  private onMessage(data: unknown): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(data));
    } catch {
      this.emit('error', { code: 'invalid_message', message: 'server sent invalid JSON' });
      return;
    }
    const result = serverMessageSchema.safeParse(parsed);
    if (!result.success) {
      this.emit('error', { code: 'invalid_message', message: result.error.message });
      return;
    }
    this.handle(result.data);
  }

  private handle(message: ServerMessage): void {
    switch (message.type) {
      case 'welcome': {
        if (message.update) this.options.doc.applyUpdate(fromBase64(message.update));
        this.sendMissing(message.stateVector);
        this.peerStates.clear();
        for (const peer of message.peers) this.peerStates.set(peer.clientId, peer.state);
        this.attempt = 0;
        this.setStatus('connected');
        this.emit('peers', this.peerStates);
        this.emit('synced', undefined);
        return;
      }
      case 'update':
        this.options.doc.applyUpdate(fromBase64(message.update));
        return;
      case 'awareness':
        if (message.state) this.peerStates.set(message.clientId, message.state);
        else this.peerStates.delete(message.clientId);
        this.emit('peers', this.peerStates);
        return;
      case 'error':
        this.emit('error', { code: message.code, message: message.message });
        return;
    }
  }

  /** Sends our own ops the server has not seen (e.g. edits made while offline). */
  private sendMissing(serverVector: Readonly<Record<string, number>>): void {
    const { doc } = this.options;
    const own = doc.opsSince(serverVector).filter((op) => op.id.client === doc.clientId);
    if (own.length > 0) this.send({ type: 'update', update: toBase64(encodeOps(own)) });
  }

  private onDocEvent(event: DocEvent): void {
    if (event.origin !== 'local' || this.statusValue !== 'connected') return;
    this.send({ type: 'update', update: toBase64(encodeOps(event.ops)) });
  }

  private updateLocal(state: AwarenessState): void {
    this.local = state;
    if (this.awarenessTimer) return;
    this.awarenessTimer = setTimeout(() => {
      this.awarenessTimer = null;
      if (this.statusValue === 'connected') this.send({ type: 'awareness', state: this.local });
    }, this.options.awarenessThrottleMs ?? 30);
  }

  private onClose(socket: WebSocketLike): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.peerStates.clear();
    this.emit('peers', this.peerStates);
    if (this.destroyed || this.offline) return;
    this.setStatus('disconnected');
    this.reconnectTimer = setTimeout(
      () => {
        this.reconnectTimer = null;
        this.connect();
      },
      backoffDelay(this.attempt++, this.backoff),
    );
  }

  private dropSocket(): void {
    const socket = this.socket;
    if (!socket) return;
    this.socket = null;
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    socket.close(1000, 'client closed');
    if (this.peerStates.size > 0) {
      this.peerStates.clear();
      this.emit('peers', this.peerStates);
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private send(message: ClientMessage): void {
    if (this.socket?.readyState === OPEN) this.socket.send(JSON.stringify(message));
  }

  private setStatus(status: ConnectionStatus): void {
    if (status === this.statusValue) return;
    this.statusValue = status;
    this.emit('status', status);
  }
}
