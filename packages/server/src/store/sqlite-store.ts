import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { DocumentStore, StoredDocument } from './types.js';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS snapshots (
    room TEXT PRIMARY KEY,
    data BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room TEXT NOT NULL,
    data BLOB NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS updates_room ON updates (room, id);
`;

const toBytes = (buffer: Buffer): Uint8Array =>
  new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);

/**
 * SQLite-backed store (WAL mode). better-sqlite3 is synchronous; each call is
 * a single indexed statement, which is cheaper than an async round-trip.
 */
export class SqliteStore implements DocumentStore {
  private readonly db: Database.Database;
  private readonly statements;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.exec(SCHEMA);
    this.statements = {
      snapshot: this.db.prepare<[string], { data: Buffer }>(
        'SELECT data FROM snapshots WHERE room = ?',
      ),
      updates: this.db.prepare<[string], { data: Buffer }>(
        'SELECT data FROM updates WHERE room = ? ORDER BY id',
      ),
      append: this.db.prepare<[string, Buffer, number]>(
        'INSERT INTO updates (room, data, created_at) VALUES (?, ?, ?)',
      ),
      upsertSnapshot: this.db.prepare<[string, Buffer, number]>(
        `INSERT INTO snapshots (room, data, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(room) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      ),
      clearUpdates: this.db.prepare<[string]>('DELETE FROM updates WHERE room = ?'),
    };
  }

  load(room: string): StoredDocument {
    const snapshot = this.statements.snapshot.get(room);
    const updates = this.statements.updates.all(room).map((row) => toBytes(row.data));
    return { snapshot: snapshot ? toBytes(snapshot.data) : null, updates };
  }

  appendUpdate(room: string, update: Uint8Array): void {
    this.statements.append.run(room, Buffer.from(update), Date.now());
  }

  replaceWithSnapshot(room: string, snapshot: Uint8Array): void {
    this.db.transaction(() => {
      this.statements.upsertSnapshot.run(room, Buffer.from(snapshot), Date.now());
      this.statements.clearUpdates.run(room);
    })();
  }

  close(): void {
    this.db.close();
  }
}
