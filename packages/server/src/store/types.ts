/** What is persisted for one document: a compacted snapshot plus the updates since. */
export interface StoredDocument {
  readonly snapshot: Uint8Array | null;
  readonly updates: readonly Uint8Array[];
}

/**
 * Persistence for documents. The server is the only writer, so a simple
 * append-only log with periodic compaction is enough.
 */
export interface DocumentStore {
  load(room: string): StoredDocument;
  appendUpdate(room: string, update: Uint8Array): void;
  /** Atomically replaces the snapshot and discards the update log. */
  replaceWithSnapshot(room: string, snapshot: Uint8Array): void;
  close(): void;
}
