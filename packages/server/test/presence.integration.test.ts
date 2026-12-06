import { afterEach, describe, expect, it } from 'vitest';
import { connectPeer, startServer, waitFor, type RunningServer, type TestPeer } from './helpers.js';

let running: RunningServer;
const peers: TestPeer[] = [];

afterEach(async () => {
  for (const p of peers.splice(0)) p.client.destroy();
  await running.server.stop();
});

describe('sync server: presence', () => {
  it('shares users and cursor selections, and removes peers that leave', async () => {
    running = await startServer();
    const alice = await connectPeer(running.url, 'presence', 'alice');
    const bob = await connectPeer(running.url, 'presence', 'bob');
    peers.push(alice, bob);
    await waitFor(() => alice.client.peers.size === 1, 3_000, 'alice to see bob');
    expect(bob.client.peers.get(alice.doc.clientId)?.user.name).toBe('alice');

    alice.doc.insert(0, 'hello');
    const caret = alice.doc.relativePosition(5);
    alice.client.setSelection({ anchor: caret, head: caret });
    await waitFor(
      () => bob.client.peers.get(alice.doc.clientId)?.selection !== null,
      3_000,
      'selection',
    );
    await waitFor(() => bob.doc.length === 5);
    const selection = bob.client.peers.get(alice.doc.clientId)?.selection;
    expect(selection && bob.doc.resolvePosition(selection.head)).toBe(5);

    bob.client.destroy();
    await waitFor(() => alice.client.peers.size === 0, 3_000, 'bob to disappear');
  });

  it('clears peers locally while offline and restores them on reconnect', async () => {
    running = await startServer();
    const alice = await connectPeer(running.url, 'presence2', 'alice');
    const bob = await connectPeer(running.url, 'presence2', 'bob');
    peers.push(alice, bob);
    await waitFor(() => alice.client.peers.size === 1);
    alice.client.setOffline(true);
    expect(alice.client.peers.size).toBe(0);
    await waitFor(() => bob.client.peers.size === 0, 3_000, 'bob to see alice leave');
    alice.client.setOffline(false);
    await waitFor(
      () => alice.client.peers.size === 1 && bob.client.peers.size === 1,
      3_000,
      'rejoin',
    );
  });
});
