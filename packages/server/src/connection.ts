import type { RawData, WebSocket } from 'ws';
import {
  clientMessageSchema,
  fromBase64,
  type ClientMessage,
  type ErrorCode,
  type ServerMessage,
} from '@weave/protocol';
import type { Config } from './config.js';
import { ProtocolError } from './errors.js';
import type { Logger } from './logger.js';
import type { Metrics } from './metrics.js';
import { TokenBucket } from './rate-limiter.js';
import type { Room, RoomMember } from './room.js';
import type { RoomRegistry } from './room-registry.js';

export interface ConnectionDeps {
  readonly config: Config;
  readonly rooms: RoomRegistry;
  readonly metrics: Metrics;
  readonly logger: Logger;
}

/** WebSocket close codes used by the server (4000-4999 are application-defined). */
export const CloseCode = {
  goingAway: 1001,
  policyViolation: 1008,
  tryAgainLater: 1013,
} as const;

/** Consecutive rate-limited messages tolerated before the connection is closed. */
const MAX_RATE_LIMIT_STRIKES = 50;

const rawToString = (data: RawData): string => {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return data instanceof ArrayBuffer ? Buffer.from(data).toString('utf8') : data.toString('utf8');
};

const peekType = (text: string): unknown => {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && 'type' in value ? value.type : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Owns one WebSocket: validates and rate-limits inbound messages, routes them
 * to the joined room and applies backpressure to outbound ones.
 */
export class Connection implements RoomMember {
  private readonly bucket: TokenBucket;
  private room: Room | null = null;
  private clientId: string | null = null;
  private strikes = 0;

  constructor(
    private readonly socket: WebSocket,
    private readonly deps: ConnectionDeps,
  ) {
    this.bucket = new TokenBucket(deps.config.RATE_MESSAGES_PER_SEC, deps.config.RATE_BURST);
    socket.on('message', (data, isBinary) => this.onMessage(data, isBinary));
    socket.on('close', () => this.onClose());
    socket.on('error', (error) => deps.logger.warn('socket error', { error: error.message }));
  }

  send(message: ServerMessage, droppable = false): void {
    if (this.socket.readyState !== this.socket.OPEN) return;
    const { BACKPRESSURE_SOFT_BYTES, BACKPRESSURE_HARD_BYTES } = this.deps.config;
    const buffered = this.socket.bufferedAmount;
    if (buffered > BACKPRESSURE_HARD_BYTES) {
      // The client cannot keep up. Dropping it is safe: on reconnect it
      // resyncs everything it missed from its state vector.
      this.deps.metrics.inc('weave_backpressure_disconnects_total');
      this.deps.logger.warn('disconnecting slow client', { clientId: this.clientId, buffered });
      this.socket.terminate();
      return;
    }
    if (droppable && buffered > BACKPRESSURE_SOFT_BYTES) {
      this.deps.metrics.inc('weave_backpressure_dropped_total');
      return;
    }
    this.socket.send(JSON.stringify(message));
  }

  close(code: number, reason: string): void {
    this.socket.close(code, reason);
  }

  private onMessage(data: RawData, isBinary: boolean): void {
    this.deps.metrics.inc('weave_messages_received_total');
    if (!this.bucket.tryTake()) {
      this.onRateLimited(data, isBinary);
      return;
    }
    this.strikes = 0;
    const message = isBinary ? null : this.parse(rawToString(data));
    if (!message) return;
    try {
      this.route(message);
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      this.deps.metrics.inc('weave_messages_rejected_total');
      this.sendError(error.code, error.message);
    }
  }

  private parse(text: string): ClientMessage | null {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      this.reject('bad_request', 'message is not valid JSON');
      return null;
    }
    const result = clientMessageSchema.safeParse(json);
    if (!result.success) {
      const issue = result.error.issues[0];
      this.reject(
        'bad_request',
        issue ? `${issue.path.join('.') || 'message'}: ${issue.message}` : 'invalid',
      );
      return null;
    }
    return result.data;
  }

  private route(message: ClientMessage): void {
    if (message.type === 'hello') {
      if (this.room) throw new ProtocolError('already_joined', 'already joined a room');
      const room = this.deps.rooms.acquire(message.room);
      try {
        room.join(this, message);
      } catch (error) {
        this.deps.rooms.release(room);
        throw error;
      }
      this.room = room;
      this.clientId = message.clientId;
      return;
    }
    if (!this.room || !this.clientId) throw new ProtocolError('not_joined', 'send hello first');
    if (message.type === 'update') this.room.applyUpdate(this.clientId, fromBase64(message.update));
    else this.room.setAwareness(this.clientId, message.state);
  }

  /**
   * Presence is ephemeral, so excess awareness messages are simply dropped.
   * Document updates are never dropped silently: a gap in a client's sequence
   * would stall every later op. Instead the connection is closed and the
   * client's reconnect resyncs whatever was lost through its state vector.
   */
  private onRateLimited(data: RawData, isBinary: boolean): void {
    this.deps.metrics.inc('weave_rate_limited_total');
    if (!isBinary && peekType(rawToString(data)) === 'update') {
      this.close(CloseCode.tryAgainLater, 'rate limit exceeded');
      return;
    }
    if (++this.strikes === 1) this.sendError('rate_limited', 'slow down');
    if (this.strikes >= MAX_RATE_LIMIT_STRIKES) {
      this.close(CloseCode.policyViolation, 'rate limit exceeded');
    }
  }

  private reject(code: ErrorCode, message: string): void {
    this.deps.metrics.inc('weave_messages_rejected_total');
    this.sendError(code, message);
  }

  private sendError(code: ErrorCode, message: string): void {
    this.send({ type: 'error', code, message });
  }

  private onClose(): void {
    if (this.room && this.clientId) {
      this.room.leave(this.clientId, this);
      this.deps.rooms.release(this.room);
    }
    this.room = null;
  }
}
