import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { configWith, createLogger } from '@weave/server';
import { Connection } from '../src/connection.js';
import { Metrics } from '../src/metrics.js';
import { TokenBucket } from '../src/rate-limiter.js';
import { RoomRegistry } from '../src/room-registry.js';
import { MemoryStore } from '../src/store/memory-store.js';

describe('TokenBucket', () => {
  it('allows a burst, then refills at the configured rate', () => {
    let now = 0;
    const bucket = new TokenBucket(10, 3, () => now);
    expect([bucket.tryTake(), bucket.tryTake(), bucket.tryTake(), bucket.tryTake()]).toEqual([
      true,
      true,
      true,
      false,
    ]);
    now += 100; // 0.1s at 10/s = 1 token
    expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(false);
    now += 10_000;
    expect([bucket.tryTake(), bucket.tryTake(), bucket.tryTake(), bucket.tryTake()]).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });
});

describe('config', () => {
  it('rejects invalid environment values with a readable error', async () => {
    const { loadConfig } = await import('@weave/server');
    expect(() => loadConfig({ PORT: 'eighty' })).toThrow(/PORT/);
    expect(loadConfig({ PORT: '9000' }).PORT).toBe(9000);
  });
});

/** Fake socket exposing only what Connection uses. */
const fakeSocket = (bufferedAmount: number) =>
  Object.assign(new EventEmitter(), {
    OPEN: 1,
    readyState: 1,
    bufferedAmount,
    send: vi.fn(),
    close: vi.fn(),
    terminate: vi.fn(),
  });

const connectionWith = (bufferedAmount: number) => {
  const socket = fakeSocket(bufferedAmount);
  const metrics = new Metrics();
  const logger = createLogger('silent');
  const config = configWith({ BACKPRESSURE_SOFT_BYTES: 100, BACKPRESSURE_HARD_BYTES: 1_000 });
  const rooms = new RoomRegistry({ store: new MemoryStore(), metrics, logger, snapshotEvery: 10 });
  const connection = new Connection(socket as unknown as WebSocket, {
    config,
    rooms,
    metrics,
    logger,
  });
  return { socket, metrics, connection };
};

describe('Connection backpressure', () => {
  const update = { type: 'update', update: 'AAAA' } as const;
  const presence = { type: 'awareness', clientId: 'x', state: null } as const;

  it('sends normally when the buffer is small', () => {
    const { socket, connection } = connectionWith(0);
    connection.send(presence, true);
    connection.send(update);
    expect(socket.send).toHaveBeenCalledTimes(2);
  });

  it('skips droppable presence messages above the soft limit but keeps updates', () => {
    const { socket, metrics, connection } = connectionWith(500);
    connection.send(presence, true);
    connection.send(update);
    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(metrics.value('weave_backpressure_dropped_total')).toBe(1);
  });

  it('disconnects clients above the hard limit so they resync on reconnect', () => {
    const { socket, metrics, connection } = connectionWith(5_000);
    connection.send(update);
    expect(socket.send).not.toHaveBeenCalled();
    expect(socket.terminate).toHaveBeenCalled();
    expect(metrics.value('weave_backpressure_disconnects_total')).toBe(1);
  });
});
