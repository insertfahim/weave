import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Doc } from '@weave/crdt';
import { SqliteStore } from '@weave/server';
import { connectPeer, startServer, waitFor } from './helpers.js';

let dir: string;
let dbPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'weave-test-'));
  dbPath = join(dir, 'weave.db');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('sync server: persistence', () => {
  it('restores documents after a restart from snapshot + update log', async () => {
    const first = await startServer({ SNAPSHOT_EVERY: 3 }, new SqliteStore(dbPath));
    const alice = await connectPeer(first.url, 'persist', 'alice');
    for (const word of ['one ', 'two ', 'three ', 'four ', 'five']) {
      alice.doc.insert(alice.doc.length, word);
    }
    await waitFor(() => first.server.metrics.value('weave_updates_applied_total') === 5);
    expect(first.server.metrics.value('weave_snapshots_total')).toBe(1);
    alice.client.destroy();
    await first.server.stop();

    const store = new SqliteStore(dbPath);
    const stored = store.load('persist');
    store.close();
    // Compaction ran at 3 updates and again on unload/shutdown, leaving no log tail.
    expect(stored.snapshot).not.toBeNull();
    expect(stored.updates).toHaveLength(0);
    expect(Doc.fromUpdate(stored.snapshot as Uint8Array).toString()).toBe(
      'one two three four five',
    );

    const second = await startServer({}, new SqliteStore(dbPath));
    const bob = await connectPeer(second.url, 'persist', 'bob');
    expect(bob.doc.toString()).toBe('one two three four five');
    bob.client.destroy();
    await second.server.stop();
  });

  it('replays the update log when no snapshot was taken', () => {
    const store = new SqliteStore(dbPath);
    const doc = new Doc({ clientId: 'w' });
    doc.insert(0, 'abc');
    store.appendUpdate('r', doc.encodeStateAsUpdate());
    const before = doc.stateVector();
    doc.insert(3, 'def');
    store.appendUpdate('r', doc.encodeStateAsUpdate(before));
    const stored = store.load('r');
    expect(stored.snapshot).toBeNull();
    const replica = new Doc();
    for (const update of stored.updates) replica.applyUpdate(update);
    expect(replica.toString()).toBe('abcdef');
    store.replaceWithSnapshot('r', doc.encodeStateAsUpdate());
    expect(store.load('r').updates).toHaveLength(0);
    store.close();
  });
});
