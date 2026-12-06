import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Doc, type DocEvent, type DocStats, type StateVector } from '@weave/crdt';
import { SyncClient, type ConnectionStatus } from '@weave/client';
import type { AwarenessState, User } from '@weave/protocol';

export interface ActivityEntry {
  readonly id: number;
  readonly at: Date;
  readonly kind: 'local' | 'remote' | 'network' | 'error';
  readonly message: string;
}

export interface Collaboration {
  readonly doc: Doc;
  /** Null until the connection effect has run. */
  readonly client: SyncClient | null;
  readonly status: ConnectionStatus;
  readonly peers: ReadonlyMap<string, AwarenessState>;
  readonly stats: DocStats;
  readonly stateVector: StateVector;
  readonly activity: readonly ActivityEntry[];
}

const MAX_ACTIVITY = 40;
let nextActivityId = 0;

const describeRemote = (event: DocEvent): string => {
  const inserts = event.ops.filter((op) => op.kind === 'insert').length;
  const deletes = event.ops.length - inserts;
  const parts = [
    inserts && `${inserts} insert${inserts === 1 ? '' : 's'}`,
    deletes && `${deletes} delete${deletes === 1 ? '' : 's'}`,
  ];
  return `Merged ${parts.filter(Boolean).join(' + ')}`;
};

/** Subscribes to a value that changes whenever the doc does. */
const useDocVersion = (doc: Doc): number => {
  const [store] = useState(() => {
    let version = 0;
    return {
      subscribe: (notify: () => void) =>
        doc.observe(() => {
          version++;
          notify();
        }),
      get: () => version,
    };
  });
  return useSyncExternalStore(store.subscribe, store.get);
};

/** Owns the Doc + SyncClient for a room and exposes reactive state for the UI. */
export const useCollaboration = (room: string, url: string, user: User): Collaboration => {
  const doc = useMemo(() => new Doc(), []);
  const [client, setClient] = useState<SyncClient | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [peers, setPeers] = useState<ReadonlyMap<string, AwarenessState>>(new Map());
  const [activity, setActivity] = useState<readonly ActivityEntry[]>([]);
  const userRef = useRef(user);
  const version = useDocVersion(doc);

  useEffect(() => {
    // Created inside the effect so StrictMode's mount/unmount/mount cycle
    // never reuses a destroyed client.
    const next = new SyncClient({ url, room, doc, user: userRef.current });
    const log = (kind: ActivityEntry['kind'], message: string): void =>
      setActivity((prev) =>
        [{ id: nextActivityId++, at: new Date(), kind, message }, ...prev].slice(0, MAX_ACTIVITY),
      );
    const unsubscribers = [
      next.on('status', (value) => {
        setStatus(value);
        log('network', `Connection ${value}`);
      }),
      next.on('peers', (value) => setPeers(new Map(value))),
      next.on('synced', () => log('network', 'Synced via state-vector handshake')),
      next.on('error', (error) => log('error', `${error.code}: ${error.message}`)),
      doc.observe((event) => {
        if (event.origin === 'remote') log('remote', describeRemote(event));
      }),
    ];
    setClient(next);
    next.connect();
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
      next.destroy();
    };
  }, [doc, room, url]);

  useEffect(() => {
    userRef.current = user;
    client?.setUser(user);
  }, [client, user]);

  // `version` changes on every doc event, so these recompute exactly when needed.
  const stats = useMemo(() => (void version, doc.stats()), [doc, version]);
  const stateVector = useMemo(() => (void version, doc.stateVector()), [doc, version]);

  return { doc, client, status, peers, stats, stateVector, activity };
};
