import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Doc, type DocEvent, type DocStats, type StateVector } from '@weave/crdt';
import { SyncClient, type ConnectionStatus } from '@weave/client';
import type { AwarenessState, User } from '@weave/protocol';

export interface ActivityEntry {
  readonly id: number;
  readonly at: Date;
  readonly kind: 'local' | 'remote' | 'network' | 'error';
  readonly message: string;
  readonly inserts: number;
  readonly deletes: number;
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

const COALESCE_MS = 2_000;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

const describeMerge = (inserts: number, deletes: number): string =>
  `Merged ${[inserts && plural(inserts, 'insert'), deletes && plural(deletes, 'delete')].filter(Boolean).join(' + ')}`;

const countOps = (event: DocEvent): { inserts: number; deletes: number } => {
  const inserts = event.ops.filter((op) => op.kind === 'insert').length;
  return { inserts, deletes: event.ops.length - inserts };
};

/** Folds a burst of remote events (live typing) into one activity entry. */
const appendRemote = (
  prev: readonly ActivityEntry[],
  event: DocEvent,
): readonly ActivityEntry[] => {
  const { inserts, deletes } = countOps(event);
  const last = prev[0];
  const now = new Date();
  if (last?.kind === 'remote' && now.getTime() - last.at.getTime() < COALESCE_MS) {
    const merged = { inserts: last.inserts + inserts, deletes: last.deletes + deletes };
    return [
      { ...last, ...merged, at: now, message: describeMerge(merged.inserts, merged.deletes) },
      ...prev.slice(1),
    ];
  }
  const entry: ActivityEntry = {
    id: nextActivityId++,
    at: now,
    kind: 'remote',
    message: describeMerge(inserts, deletes),
    inserts,
    deletes,
  };
  return [entry, ...prev].slice(0, MAX_ACTIVITY);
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
        [
          { id: nextActivityId++, at: new Date(), kind, message, inserts: 0, deletes: 0 },
          ...prev,
        ].slice(0, MAX_ACTIVITY),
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
        if (event.origin === 'remote') setActivity((prev) => appendRemote(prev, event));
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
