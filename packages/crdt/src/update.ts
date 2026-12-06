import { Decoder, Encoder } from './encoding.js';
import { CrdtError } from './errors.js';
import { idEquals } from './id.js';
import type { ClientId, DeleteOp, Id, InsertOp, Op } from './types.js';

/**
 * Binary update format (version 1):
 *
 *   update  := MAGIC VERSION varuint(#clients) string(client)* varuint(#runs) run*
 *   run     := INSERT client seq lamport origin varuint(n) string(content)
 *            | INSERT_GC client seq lamport origin varuint(n)        (deleted, no content)
 *            | DELETE client seq lamport client(target) seq(target) varuint(n)
 *   origin  := 0 | varuint(clientIndex + 1) seq
 *
 * A run packs n operations from one client with consecutive seq and Lamport
 * values. For inserts each element's origin is the previous element (normal
 * typing); for deletes the targets are consecutive ids (deleting a typed run).
 * Client ids are interned in a table so each appears once per update.
 */
const MAGIC = 0x57; // 'W'
const VERSION = 1;
const TAG_INSERT = 0;
const TAG_INSERT_GC = 1;
const TAG_DELETE = 2;

const MAX_CLIENT_ID_LENGTH = 64;
const MAX_RUN_LENGTH = 1 << 24;
const DEFAULT_MAX_OPS = 1 << 22;

export interface DecodeOptions {
  /** Upper bound on decoded ops, guarding against tiny updates that expand hugely. */
  readonly maxOps?: number;
}

type IsDeleted = (id: Id) => boolean;

interface InsertRun {
  readonly kind: 'insert';
  readonly first: InsertOp;
  readonly gc: boolean;
  content: string;
  length: number;
}

interface DeleteRun {
  readonly kind: 'delete';
  readonly first: DeleteOp;
  length: number;
}

type Run = InsertRun | DeleteRun;

const extendsInsertRun = (run: InsertRun, op: InsertOp, gc: boolean): boolean =>
  run.gc === gc &&
  op.id.client === run.first.id.client &&
  op.id.seq === run.first.id.seq + run.length &&
  op.lamport === run.first.lamport + run.length &&
  idEquals(op.origin, { client: op.id.client, seq: op.id.seq - 1 });

const extendsDeleteRun = (run: DeleteRun, op: DeleteOp): boolean =>
  op.id.client === run.first.id.client &&
  op.id.seq === run.first.id.seq + run.length &&
  op.lamport === run.first.lamport + run.length &&
  op.target.client === run.first.target.client &&
  op.target.seq === run.first.target.seq + run.length;

/** Groups ops (already in causal order) into runs. Runs are local scratch state. */
const buildRuns = (ops: readonly Op[], isDeleted: IsDeleted): Run[] => {
  const runs: Run[] = [];
  for (const op of ops) {
    const last = runs.at(-1);
    if (op.kind === 'insert') {
      const gc = isDeleted(op.id) || op.content === '';
      if (last?.kind === 'insert' && extendsInsertRun(last, op, gc)) {
        last.length++;
        if (!gc) last.content += op.content;
      } else {
        runs.push({ kind: 'insert', first: op, gc, content: gc ? '' : op.content, length: 1 });
      }
    } else if (last?.kind === 'delete' && extendsDeleteRun(last, op)) {
      last.length++;
    } else {
      runs.push({ kind: 'delete', first: op, length: 1 });
    }
  }
  return runs;
};

const collectClients = (ops: readonly Op[]): Map<ClientId, number> => {
  const table = new Map<ClientId, number>();
  const add = (client: ClientId): void => {
    if (!table.has(client)) table.set(client, table.size);
  };
  for (const op of ops) {
    add(op.id.client);
    if (op.kind === 'insert' && op.origin) add(op.origin.client);
    if (op.kind === 'delete') add(op.target.client);
  }
  return table;
};

/**
 * Encodes ops into a compact binary update. `ops` must be in causal order
 * (e.g. sorted by Lamport timestamp). Inserts whose element is deleted are
 * sent without content: tombstones only need their identity.
 */
export const encodeOps = (ops: readonly Op[], isDeleted: IsDeleted = () => false): Uint8Array => {
  const clients = collectClients(ops);
  const enc = new Encoder();
  enc.writeByte(MAGIC);
  enc.writeByte(VERSION);
  enc.writeVarUint(clients.size);
  for (const client of clients.keys()) enc.writeString(client);
  const runs = buildRuns(ops, isDeleted);
  enc.writeVarUint(runs.length);
  const clientIndex = (client: ClientId): number => clients.get(client) ?? 0;
  for (const run of runs) writeRun(enc, run, clientIndex);
  return enc.toBytes();
};

const writeRun = (enc: Encoder, run: Run, clientIndex: (c: ClientId) => number): void => {
  const { first } = run;
  if (run.kind === 'insert') enc.writeByte(run.gc ? TAG_INSERT_GC : TAG_INSERT);
  else enc.writeByte(TAG_DELETE);
  enc.writeVarUint(clientIndex(first.id.client));
  enc.writeVarUint(first.id.seq);
  enc.writeVarUint(first.lamport);
  if (run.kind === 'insert') {
    const { origin } = run.first;
    if (origin === null) {
      enc.writeVarUint(0);
    } else {
      enc.writeVarUint(clientIndex(origin.client) + 1);
      enc.writeVarUint(origin.seq);
    }
    enc.writeVarUint(run.length);
    if (!run.gc) enc.writeString(run.content);
  } else {
    enc.writeVarUint(clientIndex(run.first.target.client));
    enc.writeVarUint(run.first.target.seq);
    enc.writeVarUint(run.length);
  }
};

/** Decodes a binary update into individual ops. Throws CrdtError on malformed input. */
export const decodeUpdate = (bytes: Uint8Array, options: DecodeOptions = {}): Op[] => {
  const maxOps = options.maxOps ?? DEFAULT_MAX_OPS;
  const dec = new Decoder(bytes);
  if (dec.readByte() !== MAGIC) throw new CrdtError('not a weave update');
  const version = dec.readByte();
  if (version !== VERSION) throw new CrdtError(`unsupported update version ${version}`);
  const clientCount = dec.readVarUint();
  if (clientCount > bytes.length) throw new CrdtError('client table larger than update');
  const clients: ClientId[] = [];
  for (let i = 0; i < clientCount; i++) {
    const client = dec.readString(MAX_CLIENT_ID_LENGTH);
    if (client.length === 0) throw new CrdtError('empty client id');
    clients.push(client);
  }
  const runCount = dec.readVarUint();
  const ops: Op[] = [];
  const clientAt = (index: number): ClientId => {
    const client = clients[index];
    if (client === undefined) throw new CrdtError(`unknown client index ${index}`);
    return client;
  };
  for (let i = 0; i < runCount; i++) {
    readRun(dec, clientAt, ops);
    if (ops.length > maxOps) throw new CrdtError(`update exceeds ${maxOps} operations`);
  }
  if (!dec.done) throw new CrdtError('trailing bytes after update');
  return ops;
};

const readPositive = (dec: Decoder, what: string): number => {
  const value = dec.readVarUint();
  if (value < 1) throw new CrdtError(`${what} must be >= 1`);
  return value;
};

const readRunLength = (dec: Decoder): number => {
  const length = readPositive(dec, 'run length');
  if (length > MAX_RUN_LENGTH) throw new CrdtError('run too long');
  return length;
};

const readRun = (dec: Decoder, clientAt: (i: number) => ClientId, out: Op[]): void => {
  const tag = dec.readByte();
  const client = clientAt(dec.readVarUint());
  const seq = readPositive(dec, 'seq');
  const lamport = readPositive(dec, 'lamport');
  if (tag === TAG_DELETE) {
    const targetClient = clientAt(dec.readVarUint());
    const targetSeq = readPositive(dec, 'target seq');
    const length = readRunLength(dec);
    for (let k = 0; k < length; k++) {
      out.push({
        kind: 'delete',
        id: { client, seq: seq + k },
        lamport: lamport + k,
        target: { client: targetClient, seq: targetSeq + k },
      });
    }
    return;
  }
  if (tag !== TAG_INSERT && tag !== TAG_INSERT_GC) throw new CrdtError(`unknown run tag ${tag}`);
  const originRef = dec.readVarUint();
  const origin: Id | null =
    originRef === 0 ? null : { client: clientAt(originRef - 1), seq: readPositive(dec, 'seq') };
  const length = readRunLength(dec);
  const content = tag === TAG_INSERT ? dec.readString(length) : '';
  if (tag === TAG_INSERT && content.length !== length) {
    throw new CrdtError('insert run content length mismatch');
  }
  for (let k = 0; k < length; k++) {
    out.push({
      kind: 'insert',
      id: { client, seq: seq + k },
      lamport: lamport + k,
      origin: k === 0 ? origin : { client, seq: seq + k - 1 },
      content: content.charAt(k),
    });
  }
};
