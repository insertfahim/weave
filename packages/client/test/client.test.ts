import { describe, expect, it } from 'vitest';
import { Doc } from '@weave/crdt';
import { SyncClient, backoffDelay, type WebSocketLike } from '@weave/client';

describe('backoffDelay', () => {
  const options = { minDelayMs: 100, maxDelayMs: 5_000 };

  it('grows exponentially up to the cap', () => {
    const max = () => 1;
    expect([0, 1, 2, 3, 10].map((n) => backoffDelay(n, options, max))).toEqual([
      100, 200, 400, 800, 5_000,
    ]);
  });

  it('applies jitter but never goes below the minimum', () => {
    expect(backoffDelay(5, options, () => 0)).toBe(100);
    expect(backoffDelay(5, options, () => 0.5)).toBe(1_600);
  });
});

/** In-memory socket that records what the client sends. */
class FakeSocket implements WebSocketLike {
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const setup = () => {
  const sockets: FakeSocket[] = [];
  const doc = new Doc({ clientId: 'me' });
  const client = new SyncClient({
    url: 'ws://test',
    room: 'r',
    doc,
    user: { name: 'Me', color: '#abcdef' },
    createSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
  });
  return { sockets, doc, client };
};

describe('SyncClient handshake', () => {
  it('sends hello with its state vector, then pushes ops the server lacks', () => {
    const { sockets, doc, client } = setup();
    doc.insert(0, 'offline edit');
    client.connect();
    const socket = sockets[0] as FakeSocket;
    socket.open();
    expect(socket.sent[0]).toMatchObject({
      type: 'hello',
      clientId: 'me',
      stateVector: { me: 12 },
    });
    socket.receive({ type: 'welcome', update: null, stateVector: { me: 4 }, peers: [] });
    expect(client.status).toBe('connected');
    expect(socket.sent[1]).toMatchObject({ type: 'update' });
  });

  it('streams local edits only once connected', () => {
    const { sockets, doc, client } = setup();
    client.connect();
    const socket = sockets[0] as FakeSocket;
    socket.open();
    doc.insert(0, 'a'); // before welcome: covered by the handshake instead
    socket.receive({ type: 'welcome', update: null, stateVector: {}, peers: [] });
    doc.insert(1, 'b');
    expect(socket.sent.map((m) => m.type)).toEqual(['hello', 'update', 'update']);
  });

  it('reports invalid server messages without throwing', () => {
    const { sockets, client } = setup();
    const errors: string[] = [];
    client.on('error', (e) => errors.push(e.code));
    client.connect();
    const socket = sockets[0] as FakeSocket;
    socket.open();
    socket.onmessage?.({ data: 'garbage' });
    socket.receive({ type: 'welcome' });
    expect(errors).toEqual(['invalid_message', 'invalid_message']);
  });

  it('stays disconnected while simulated offline', () => {
    const { sockets, client } = setup();
    client.setOffline(true);
    client.connect();
    expect(sockets).toHaveLength(0);
    expect(client.status).toBe('offline');
    client.setOffline(false);
    expect(sockets).toHaveLength(1);
    expect(client.status).toBe('connecting');
    client.destroy();
  });
});
