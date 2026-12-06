import type { DocumentStore, StoredDocument } from './types.js';

/** In-memory store for tests and ephemeral demos. */
export class MemoryStore implements DocumentStore {
  private readonly docs = new Map<string, StoredDocument>();

  load(room: string): StoredDocument {
    return this.docs.get(room) ?? { snapshot: null, updates: [] };
  }

  appendUpdate(room: string, update: Uint8Array): void {
    const current = this.load(room);
    this.docs.set(room, { ...current, updates: [...current.updates, update] });
  }

  replaceWithSnapshot(room: string, snapshot: Uint8Array): void {
    this.docs.set(room, { snapshot, updates: [] });
  }

  close(): void {
    this.docs.clear();
  }
}
