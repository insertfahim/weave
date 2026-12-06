import { afterEach, describe, expect, it } from 'vitest';
import type { Doc } from '@weave/crdt';
import { connectPeer, startServer, waitFor, type RunningServer, type TestPeer } from './helpers.js';

let running: RunningServer;
const peers: TestPeer[] = [];

const peer = async (room: string, name: string, doc?: Doc): Promise<TestPeer> => {
  const p = await connectPeer(running.url, room, name, doc);
  peers.push(p);
  return p;
};

afterEach(async () => {
  for (const p of peers.splice(0)) p.client.destroy();
  await running.server.stop();
});

describe('sync server: document sync', () => {
  it('propagates edits between clients in real time', async () => {
    running = await startServer();
    const alice = await peer('doc', 'alice');
    const bob = await peer('doc', 'bob');
    alice.doc.insert(0, 'Hello');
    await waitFor(() => bob.doc.toString() === 'Hello', 3_000, 'bob to receive');
    bob.doc.insert(5, ', world');
    await waitFor(() => alice.doc.toString() === 'Hello, world', 3_000, 'alice to receive');
  });

  it('converges under concurrent edits from three clients', async () => {
    running = await startServer();
    const clients = await Promise.all(['a', 'b', 'c'].map((n) => peer('busy', n)));
    clients[0]?.doc.insert(0, 'shared base text');
    await waitFor(() => clients.every((c) => c.doc.length === 16));
    for (let round = 0; round < 20; round++) {
      for (const [i, c] of clients.entries()) {
        const at = (round * 7 + i * 3) % (c.doc.length + 1);
        if (round % 4 === 3 && c.doc.length > 0) c.doc.delete(Math.min(at, c.doc.length - 1), 1);
        else c.doc.insert(at, String(i));
      }
    }
    const expected = (): boolean =>
      clients.every((c) => c.doc.toString() === clients[0]?.doc.toString());
    await waitFor(
      () => expected() && clients.every((c) => c.doc.stats().ops === clients[0]?.doc.stats().ops),
    );
    expect(clients[0]?.doc.length).toBeGreaterThan(16);
  });

  it('sends a late joiner the full document', async () => {
    running = await startServer();
    const alice = await peer('late', 'alice');
    alice.doc.insert(0, 'written before bob arrived');
    alice.doc.delete(0, 8);
    await waitFor(() => running.server.metrics.value('weave_updates_applied_total') >= 2);
    const bob = await peer('late', 'bob');
    expect(bob.doc.toString()).toBe('before bob arrived');
  });

  it('isolates rooms from each other', async () => {
    running = await startServer();
    const a = await peer('room-a', 'a');
    const b = await peer('room-b', 'b');
    a.doc.insert(0, 'only in A');
    const a2 = await peer('room-a', 'a2');
    await waitFor(() => a2.doc.toString() === 'only in A');
    expect(b.doc.toString()).toBe('');
  });

  it('merges edits made on both sides while one client was offline', async () => {
    running = await startServer();
    const alice = await peer('offline', 'alice');
    const bob = await peer('offline', 'bob');
    alice.doc.insert(0, 'The quick fox');
    await waitFor(() => bob.doc.toString() === 'The quick fox');

    bob.client.setOffline(true);
    expect(bob.client.status).toBe('offline');
    bob.doc.insert(10, 'brown ');
    alice.doc.insert(13, ' jumps');
    await waitFor(() => running.server.metrics.value('weave_updates_applied_total') >= 2);
    expect(bob.doc.toString()).toBe('The quick brown fox');

    bob.client.setOffline(false);
    const merged = 'The quick brown fox jumps';
    await waitFor(
      () => alice.doc.toString() === merged && bob.doc.toString() === merged,
      3_000,
      'merge',
    );
  });

  it('recovers automatically after the connection drops', async () => {
    running = await startServer();
    const alice = await peer('drop', 'alice');
    const bob = await peer('drop', 'bob');
    // Simulate a network failure the client did not initiate.
    const port = running.port;
    await running.server.stop();
    await waitFor(() => alice.client.status !== 'connected' && bob.client.status !== 'connected');
    alice.doc.insert(0, 'typed during outage');
    running = await startServer({ PORT: port });
    await waitFor(
      () => bob.doc.toString() === 'typed during outage',
      5_000,
      'resync after restart',
    );
  });
});
