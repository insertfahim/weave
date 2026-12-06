import { Doc } from '@weave/crdt';
import { SyncClient } from '@weave/client';
import {
  configWith,
  createWeaveServer,
  MemoryStore,
  type Config,
  type DocumentStore,
  type WeaveServer,
} from '@weave/server';

export interface RunningServer {
  readonly server: WeaveServer;
  readonly port: number;
  readonly url: string;
  readonly http: string;
}

export const startServer = async (
  overrides: Partial<Config> = {},
  store: DocumentStore = new MemoryStore(),
): Promise<RunningServer> => {
  const config = configWith({ PORT: 0, HOST: '127.0.0.1', LOG_LEVEL: 'silent', ...overrides });
  const server = createWeaveServer({ config, store });
  const port = await server.start();
  return { server, port, url: `ws://127.0.0.1:${port}/ws`, http: `http://127.0.0.1:${port}` };
};

export const waitFor = async (
  check: () => boolean,
  timeoutMs = 3_000,
  what = 'condition',
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

export interface TestPeer {
  readonly doc: Doc;
  readonly client: SyncClient;
}

let colorIndex = 0;
const COLORS = ['#e11d48', '#2563eb', '#16a34a', '#d97706'];

export const connectPeer = async (
  url: string,
  room: string,
  name: string,
  doc = new Doc(),
): Promise<TestPeer> => {
  const client = new SyncClient({
    url,
    room,
    doc,
    user: { name, color: COLORS[colorIndex++ % COLORS.length] ?? '#000000' },
    backoff: { minDelayMs: 20, maxDelayMs: 100 },
    awarenessThrottleMs: 5,
  });
  const synced = new Promise<void>((resolve) => client.on('synced', () => resolve()));
  client.connect();
  await synced;
  return { doc, client };
};

export interface RawSocket {
  readonly socket: WebSocket;
  readonly messages: unknown[];
  readonly closed: Promise<{ code: number; reason: string }>;
  send(message: unknown): void;
}

/** A bare protocol-level socket for exercising validation paths. */
export const openRaw = async (url: string): Promise<RawSocket> => {
  const socket = new WebSocket(url);
  const messages: unknown[] = [];
  socket.addEventListener('message', (event) => messages.push(JSON.parse(String(event.data))));
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    socket.addEventListener('close', (event) =>
      resolve({ code: event.code, reason: event.reason }),
    ),
  );
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });
  return {
    socket,
    messages,
    closed,
    send: (message) => socket.send(typeof message === 'string' ? message : JSON.stringify(message)),
  };
};

export const hello = (room: string, clientId: string) => ({
  type: 'hello',
  version: 1,
  room,
  clientId,
  stateVector: {},
  awareness: { user: { name: clientId, color: '#123456' }, selection: null },
});
