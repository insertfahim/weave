import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { MAX_MESSAGE_BYTES } from '@weave/protocol';
import type { Config } from './config.js';
import { CloseCode, Connection } from './connection.js';
import { createHttpHandler } from './http.js';
import { createLogger, type Logger } from './logger.js';
import { Metrics } from './metrics.js';
import { RoomRegistry } from './room-registry.js';
import { SqliteStore } from './store/sqlite-store.js';
import type { DocumentStore } from './store/types.js';

export interface WeaveServerOptions {
  readonly config: Config;
  readonly store?: DocumentStore;
  readonly logger?: Logger;
}

export interface WeaveServer {
  readonly metrics: Metrics;
  readonly rooms: RoomRegistry;
  /** Starts listening; resolves with the bound port (useful with PORT=0). */
  start(): Promise<number>;
  /** Graceful shutdown: refuse new work, close sockets, snapshot rooms, close the store. */
  stop(): Promise<void>;
}

const HEARTBEAT_MS = 30_000;

export const createWeaveServer = (options: WeaveServerOptions): WeaveServer => {
  const { config } = options;
  const logger = options.logger ?? createLogger(config.LOG_LEVEL);
  const store = options.store ?? new SqliteStore(config.DB_PATH);
  const metrics = new Metrics();
  const rooms = new RoomRegistry({ store, metrics, logger, snapshotEvery: config.SNAPSHOT_EVERY });
  let shuttingDown = false;

  const http: Server = createServer(
    createHttpHandler({
      metrics,
      staticDir: config.STATIC_DIR,
      isShuttingDown: () => shuttingDown,
      startedAt: Date.now(),
    }),
  );
  const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: MAX_MESSAGE_BYTES });
  const alive = new WeakMap<WebSocket, boolean>();

  wss.on('connection', (socket) => {
    if (shuttingDown) {
      socket.close(CloseCode.goingAway, 'server shutting down');
      return;
    }
    alive.set(socket, true);
    socket.on('pong', () => alive.set(socket, true));
    metrics.set('weave_connections', wss.clients.size);
    socket.on('close', () => metrics.set('weave_connections', wss.clients.size));
    new Connection(socket, { config, rooms, metrics, logger });
  });

  // Detect half-open TCP connections that would otherwise hold presence forever.
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!alive.get(socket)) {
        socket.terminate();
        continue;
      }
      alive.set(socket, false);
      socket.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const start = async (): Promise<number> => {
    http.listen(config.PORT, config.HOST);
    await once(http, 'listening');
    const { port } = http.address() as AddressInfo;
    logger.info('weave server listening', { host: config.HOST, port });
    return port;
  };

  const closeSockets = async (): Promise<void> => {
    const closed = [...wss.clients].map((socket) => {
      socket.close(CloseCode.goingAway, 'server shutting down');
      return once(socket, 'close');
    });
    const timeout = new Promise<void>((done) =>
      setTimeout(done, config.SHUTDOWN_TIMEOUT_MS).unref(),
    );
    await Promise.race([Promise.all(closed), timeout]);
    for (const socket of wss.clients) socket.terminate();
  };

  const stop = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(heartbeat);
    logger.info('shutting down', { connections: wss.clients.size, rooms: rooms.size });
    const httpClosed = new Promise<void>((done) => http.close(() => done()));
    await closeSockets();
    wss.close();
    rooms.flushAll();
    store.close();
    http.closeAllConnections();
    await httpClosed;
    logger.info('shutdown complete');
  };

  return { metrics, rooms, start, stop };
};
